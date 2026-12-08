/* Hawks War Room Playoff Machine engine.
   Standings, NFL tiebreakers (division + wild card) and Monte Carlo odds.
   Used by /playoffs on the page and inside its Web Worker. */
(function (root) {
  "use strict";

  function Engine(data) {
    const ids = Object.keys(data.teams).sort();
    const N = ids.length;
    const ix = {};
    ids.forEach((t, i) => (ix[t] = i));
    const confs = ["AFC", "NFC"];
    const divNames = [];
    const conf = new Int8Array(N), div = new Int8Array(N);
    ids.forEach((t, i) => {
      const tm = data.teams[t];
      conf[i] = confs.indexOf(tm.conf);
      if (divNames.indexOf(tm.div) < 0) divNames.push(tm.div);
    });
    divNames.sort();
    ids.forEach((t, i) => (div[i] = divNames.indexOf(data.teams[t].div)));
    const divTeams = divNames.map((_, d) => ids.map((_, i) => i).filter((i) => div[i] === d));
    const confDivs = [0, 1].map((c) => divNames.map((_, d) => d).filter((d) => conf[divTeams[d][0]] === c));

    const games = data.games;
    const G = games.length;
    const gh = new Int8Array(G), ga = new Int8Array(G), sameDiv = new Uint8Array(G), sameConf = new Uint8Array(G), neutral = new Uint8Array(G);
    const actual = new Float64Array(G); // home margin, NaN if not played
    const teamGames = ids.map(() => []);
    games.forEach((g, k) => {
      gh[k] = ix[g.h]; ga[k] = ix[g.a];
      sameDiv[k] = div[gh[k]] === div[ga[k]] ? 1 : 0;
      sameConf[k] = conf[gh[k]] === conf[ga[k]] ? 1 : 0;
      neutral[k] = g.n ? 1 : 0;
      actual[k] = g.hs != null && g.as != null ? g.hs - g.as : NaN;
      teamGames[gh[k]].push(k);
      teamGames[ga[k]].push(k);
    });

    // Team strength from completed games: points per game margin, pulled toward zero.
    const rating = new Float64Array(N);
    (function () {
      const pd = new Float64Array(N), gp = new Float64Array(N);
      for (let k = 0; k < G; k++) {
        if (isNaN(actual[k])) continue;
        pd[gh[k]] += actual[k]; pd[ga[k]] -= actual[k]; gp[gh[k]]++; gp[ga[k]]++;
      }
      for (let i = 0; i < N; i++) rating[i] = gp[i] ? (pd[i] / gp[i]) * (gp[i] / (gp[i] + 6)) : 0;
    })();
    const HFA = 1.8, SD = 13.5;
    function erf(x) { // Abramowitz-Stegun
      const s = x < 0 ? -1 : 1; x = Math.abs(x);
      const t = 1 / (1 + 0.3275911 * x);
      const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
      return s * y;
    }
    function expMargin(k) { return rating[gh[k]] - rating[ga[k]] + (neutral[k] ? 0 : HFA); }
    function homeWinProb(k) { return 0.5 * (1 + erf(expMargin(k) / (SD * Math.SQRT2))); }

    /* ---------- standings for one set of margins ---------- */
    // M: Float64Array of home margins (NaN = not played)
    function evaluate(M) {
      const W = new Float64Array(N), GP = new Float64Array(N), DW = new Float64Array(N), DG = new Float64Array(N),
        CW = new Float64Array(N), CG = new Float64Array(N), PD = new Float64Array(N), L = new Float64Array(N), Tt = new Float64Array(N);
      for (let k = 0; k < G; k++) {
        const m = M[k];
        if (m !== m) continue;
        const h = gh[k], a = ga[k];
        const hv = m > 0 ? 1 : m < 0 ? 0 : 0.5;
        W[h] += hv; W[a] += 1 - hv; GP[h]++; GP[a]++; // W counts a tie as half a win (for win pct)
        if (hv === 1) L[a]++; else if (hv === 0) L[h]++; else { Tt[h]++; Tt[a]++; }
        PD[h] += m; PD[a] -= m;
        if (sameDiv[k]) { DW[h] += hv; DW[a] += 1 - hv; DG[h]++; DG[a]++; }
        if (sameConf[k]) { CW[h] += hv; CW[a] += 1 - hv; CG[h]++; CG[a]++; }
      }
      const pct = new Float64Array(N);
      for (let i = 0; i < N; i++) pct[i] = GP[i] ? W[i] / GP[i] : 0;
      return { M, W, L, T: Tt, GP, DW, DG, CW, CG, PD, pct, sov: null, sos: null };
    }
    function hv(M, k) { const m = M[k]; return m > 0 ? 1 : m < 0 ? 0 : 0.5; }

    function strength(S) {
      if (S.sov) return;
      const ow = new Float64Array(N), og = new Float64Array(N), vw = new Float64Array(N), vg = new Float64Array(N);
      for (let k = 0; k < G; k++) {
        const m = S.M[k];
        if (m !== m) continue;
        const h = gh[k], a = ga[k], r = hv(S.M, k);
        ow[h] += S.W[a]; og[h] += S.GP[a]; ow[a] += S.W[h]; og[a] += S.GP[h];
        if (r > 0) { vw[h] += r * S.W[a]; vg[h] += r * S.GP[a]; }
        if (r < 1) { vw[a] += (1 - r) * S.W[h]; vg[a] += (1 - r) * S.GP[h]; }
      }
      S.sos = new Float64Array(N); S.sov = new Float64Array(N);
      for (let i = 0; i < N; i++) { S.sos[i] = og[i] ? ow[i] / og[i] : 0; S.sov[i] = vg[i] ? vw[i] / vg[i] : 0; }
    }

    // record of each team in `group` vs the other members
    function h2hRecords(S, group) {
      const inG = new Uint8Array(N); group.forEach((t) => (inG[t] = 1));
      const w = {}, g = {}, beat = {};
      group.forEach((t) => { w[t] = 0; g[t] = 0; beat[t] = {}; });
      group.forEach((t) => {
        teamGames[t].forEach((k) => {
          const m = S.M[k]; if (m !== m) return;
          const o = gh[k] === t ? ga[k] : gh[k];
          if (!inG[o]) return;
          const r = gh[k] === t ? hv(S.M, k) : 1 - hv(S.M, k);
          w[t] += r; g[t]++;
          beat[t][o] = (beat[t][o] || 0) + (r - 0.5);
        });
      });
      return { w, g, beat };
    }
    function stepH2HDiv(S, group) {
      const r = h2hRecords(S, group);
      if (group.some((t) => !r.g[t])) return null;
      return group.map((t) => r.w[t] / r.g[t]);
    }
    function stepH2HWC(S, group) {
      const r = h2hRecords(S, group);
      if (group.length === 2) {
        const [a, b] = group;
        if (!r.g[a]) return null;
        return [r.w[a] / r.g[a], r.w[b] / r.g[b]];
      }
      // 3+ clubs: only a sweep counts (one beat everyone, or one lost to everyone)
      for (const t of group) {
        if (group.every((o) => o === t || (r.beat[t][o] || 0) > 0)) return group.map((x) => (x === t ? 1 : 0));
      }
      for (const t of group) {
        if (group.every((o) => o === t || (r.beat[t][o] !== undefined && r.beat[t][o] < 0))) return group.map((x) => (x === t ? 0 : 1));
      }
      return null;
    }
    function stepDiv(S, group) { return group.map((t) => (S.DG[t] ? S.DW[t] / S.DG[t] : 0)); }
    function stepConf(S, group) { return group.map((t) => (S.CG[t] ? S.CW[t] / S.CG[t] : 0)); }
    // each club's record (wins, games) against opponents every club in `group` has played
    function commonRecords(S, group) {
      const opps = group.map((t) => {
        const s = new Set();
        teamGames[t].forEach((k) => { if (S.M[k] === S.M[k]) s.add(gh[k] === t ? ga[k] : gh[k]); });
        return s;
      });
      const common = [...opps[0]].filter((o) => !group.includes(o) && opps.every((s) => s.has(o)));
      if (!common.length) return null;
      const cs = new Set(common);
      return group.map((t) => {
        let w = 0, g = 0;
        teamGames[t].forEach((k) => {
          if (S.M[k] !== S.M[k]) return;
          const o = gh[k] === t ? ga[k] : gh[k];
          if (!cs.has(o)) return;
          w += gh[k] === t ? hv(S.M, k) : 1 - hv(S.M, k); g++;
        });
        return { w, g };
      });
    }
    function stepCommon(S, group, minGames) {
      const r = commonRecords(S, group);
      if (!r || r.some((x) => x.g < minGames)) return null;
      return r.map((x) => x.w / x.g);
    }
    function stepSOV(S, group) { strength(S); return group.map((t) => S.sov[t]); }
    function stepSOS(S, group) { strength(S); return group.map((t) => S.sos[t]); }
    function stepPts(S, group) { return group.map((t) => S.PD[t]); }
    function stepCoin(S, group) { return group.map((t) => -((t * 2654435761 + 97) % 1000)); }

    const DIV_STEPS = [["Head-to-head", stepH2HDiv], ["Division record", stepDiv], ["Common games", (S, g) => stepCommon(S, g, 1)],
      ["Conference record", stepConf], ["Strength of victory", stepSOV], ["Strength of schedule", stepSOS], ["Point differential", stepPts], ["Coin flip", stepCoin]];
    const WC_STEPS = [["Head-to-head", stepH2HWC], ["Conference record", stepConf], ["Common games", (S, g) => stepCommon(S, g, 4)],
      ["Strength of victory", stepSOV], ["Strength of schedule", stepSOS], ["Point differential", stepPts], ["Coin flip", stepCoin]];

    // returns {team, why} for the best club in group (all tied on pct)
    function pickBest(S, group, steps, why) {
      if (group.length === 1) return { team: group[0], why: why || null };
      for (const [name, fn] of steps) {
        const v = fn(S, group);
        if (!v) continue;
        let mx = -Infinity; v.forEach((x) => (mx = Math.max(mx, x)));
        const top = group.filter((_, i) => v[i] >= mx - 1e-9);
        if (top.length < group.length) return pickBest(S, top, steps, why || name);
      }
      return { team: group[0], why: "Coin flip" };
    }

    // two-club tie, step by step: division steps for division rivals, wild-card steps otherwise.
    // returns {winner, why, div, steps:[{name, a, b, wa, ga, wb, gb}]}; winner null = coin flip
    function compare2(S, a, b) {
      const sameD = div[a] === div[b], steps = sameD ? DIV_STEPS : WC_STEPS, out = [];
      for (const [name, fn] of steps) {
        if (name === "Coin flip") break;
        const v = fn(S, [a, b]);
        const row = { name, a: v ? v[0] : null, b: v ? v[1] : null };
        if (name === "Head-to-head") { const r = h2hRecords(S, [a, b]); row.wa = r.w[a]; row.ga = r.g[a]; }
        else if (name === "Division record") { row.wa = S.DW[a]; row.ga = S.DG[a]; row.wb = S.DW[b]; row.gb = S.DG[b]; }
        else if (name === "Conference record") { row.wa = S.CW[a]; row.ga = S.CG[a]; row.wb = S.CW[b]; row.gb = S.CG[b]; }
        else if (name === "Common games") { const r = commonRecords(S, [a, b]); if (r) { row.wa = r[0].w; row.ga = r[0].g; row.wb = r[1].w; row.gb = r[1].g; } row.min = sameD ? 1 : 4; }
        out.push(row);
        if (v && Math.abs(v[0] - v[1]) > 1e-9) return { winner: v[0] > v[1] ? a : b, why: name, div: sameD, steps: out };
      }
      return { winner: null, why: "Coin flip", div: sameD, steps: out };
    }

    function orderDivision(S, teams) {
      const rest = teams.slice().sort((a, b) => S.pct[b] - S.pct[a]);
      const out = [], why = {};
      while (rest.length) {
        const p = S.pct[rest[0]];
        const tied = rest.filter((t) => Math.abs(S.pct[t] - p) < 1e-9);
        const r = pickBest(S, tied, DIV_STEPS);
        if (tied.length > 1) why[r.team] = r.why;
        out.push(r.team);
        rest.splice(rest.indexOf(r.team), 1);
      }
      return { order: out, why };
    }

    // order clubs from different divisions (div rank used to pre-filter), up to `limit`
    function orderWC(S, teams, divRank, limit, divWhy) {
      const rest = teams.slice().sort((a, b) => S.pct[b] - S.pct[a]);
      const out = [], why = {};
      while (rest.length && out.length < limit) {
        const p = S.pct[rest[0]];
        const tied = rest.filter((t) => Math.abs(S.pct[t] - p) < 1e-9);
        let cand = tied;
        if (tied.length > 1) {
          const best = {};
          tied.forEach((t) => { if (best[div[t]] === undefined || divRank[t] < divRank[best[div[t]]]) best[div[t]] = t; });
          cand = Object.values(best);
        }
        const r = pickBest(S, cand, WC_STEPS);
        if (tied.length > 1) why[r.team] = r.why || (cand.length === 1 ? (divWhy && divWhy[r.team] ? divWhy[r.team] + " (division)" : "Division tiebreaker") : null);
        out.push(r.team);
        rest.splice(rest.indexOf(r.team), 1);
      }
      return { order: out, why };
    }

    // full seeding for a conference. limit: how many seeds to resolve (7 for sims, 16 for display)
    function seedConference(S, c, limit) {
      const divRank = new Int8Array(N), divOrder = {}, why = {};
      confDivs[c].forEach((d) => {
        const r = orderDivision(S, divTeams[d]);
        divOrder[d] = r.order;
        r.order.forEach((t, i) => (divRank[t] = i));
        Object.assign(why, r.why);
      });
      const winners = confDivs[c].map((d) => divOrder[d][0]);
      const divWhy = Object.assign({}, why);
      const w = orderWC(S, winners, divRank, 4, divWhy);
      Object.assign(why, w.why);
      const others = [];
      confDivs[c].forEach((d) => divOrder[d].slice(1).forEach((t) => others.push(t)));
      const wc = orderWC(S, others, divRank, Math.max(0, limit - 4), divWhy);
      Object.assign(why, wc.why);
      return { seeds: w.order.concat(wc.order), divOrder, divRank, why };
    }

    /* ---------- simulation ---------- */
    function rng(seed) {
      let s = seed >>> 0;
      return function () {
        s = (s + 0x6d2b79f5) >>> 0; let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    function gauss(r) { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

    // picks: {gameIndex: "h"|"a"}; focus: team index to track per-game impact for
    function simulate(picks, opts) {
      opts = opts || {};
      const n = opts.n || 10000, r = rng(opts.seed || 20261205), focus = opts.focus;
      const open = [];
      for (let k = 0; k < G; k++) if (actual[k] !== actual[k]) open.push(k);
      const mu = open.map(expMargin);
      const made = new Float64Array(N), divw = new Float64Array(N), top = new Float64Array(N), seedCt = ids.map(() => new Float64Array(8));
      // focus team tracking
      const fWinsHist = {}; // final wins -> [sims, made, div]
      const gHomeSims = new Float64Array(G), gHomeMade = new Float64Array(G), gAwayMade = new Float64Array(G), gHomeDiv = new Float64Array(G), gAwayDiv = new Float64Array(G);
      let fMade = 0;
      const M = Float64Array.from(actual);
      for (let s = 0; s < n; s++) {
        for (let j = 0; j < open.length; j++) {
          const k = open[j];
          let m = Math.round(mu[j] + SD * gauss(r));
          if (m === 0) m = r() < 0.5 ? 1 : -1;
          const p = picks[k];
          if ((p === "h" && m < 0) || (p === "a" && m > 0)) m = -m;
          M[k] = m;
        }
        const S = evaluate(M);
        let fIn = 0, fDiv = 0;
        for (let c = 0; c < 2; c++) {
          const sd = seedConference(S, c, 7);
          sd.seeds.forEach((t, i) => {
            made[t]++; seedCt[t][i + 1]++;
            if (i < 4) divw[t]++;
            if (i === 0) top[t]++;
            if (t === focus) { fIn = 1; fDiv = i < 4 ? 1 : 0; }
          });
        }
        if (focus != null) {
          fMade += fIn;
          const fw = S.W[focus] - S.T[focus] / 2;
          const h = fWinsHist[fw] || (fWinsHist[fw] = [0, 0, 0]);
          h[0]++; h[1] += fIn; h[2] += fDiv;
          for (let j = 0; j < open.length; j++) {
            const k = open[j];
            if (M[k] > 0) { gHomeSims[k]++; gHomeMade[k] += fIn; gHomeDiv[k] += fDiv; }
            else { gAwayMade[k] += fIn; gAwayDiv[k] += fDiv; }
          }
        }
      }
      const pc = (a) => Array.from(a, (x) => (100 * x) / n);
      const impact = {};
      if (focus != null) {
        open.forEach((k) => {
          const hs = gHomeSims[k], as = n - hs;
          impact[k] = {
            home: hs ? (100 * gHomeMade[k]) / hs : null, away: as ? (100 * gAwayMade[k]) / as : null,
            homeDiv: hs ? (100 * gHomeDiv[k]) / hs : null, awayDiv: as ? (100 * gAwayDiv[k]) / as : null,
            homeShare: (100 * hs) / n,
          };
        });
      }
      return { n, made: pc(made), div: pc(divw), top: pc(top), seeds: seedCt.map((a) => Array.from(a, (x) => (100 * x) / n)), focusMade: (100 * fMade) / n, winsHist: fWinsHist, impact };
    }

    // margins with picks applied to unplayed games (unpicked stay unplayed)
    function marginsWithPicks(picks) {
      const M = Float64Array.from(actual);
      for (const k in picks) if (M[k] !== M[k]) M[k] = picks[k] === "h" ? 1 : -1;
      return M;
    }

    // Clinch/elimination by wins alone (ignores tiebreakers, so it only claims what is certain)
    function certainty(picks, c) {
      const lo = new Float64Array(N), hi = new Float64Array(N), cur = evaluate(marginsWithPicks(picks));
      for (let i = 0; i < N; i++) { lo[i] = cur.W[i]; hi[i] = cur.W[i]; }
      for (let k = 0; k < G; k++) {
        if (actual[k] === actual[k] || picks[k]) continue;
        hi[gh[k]]++; hi[ga[k]]++;
      }
      const res = {};
      const cTeams = ids.map((_, i) => i).filter((i) => conf[i] === c);
      cTeams.forEach((t) => {
        // division clinched: no division rival can reach my floor
        const rivals = divTeams[div[t]].filter((x) => x !== t);
        const divIn = rivals.every((x) => hi[x] < lo[t]);
        const divOut = rivals.some((x) => lo[x] > hi[t]);
        // playoff spot: at most 6 conference teams can match my floor, and none of them can steal my division... keep simple
        const others = cTeams.filter((x) => x !== t);
        const canCatch = others.filter((x) => hi[x] >= lo[t]).length;
        const ahead = others.filter((x) => lo[x] > hi[t]);
        // eliminated if 7 teams are surely ahead, counting at most 4 division winners + 3 wild cards
        let out = false;
        if (ahead.length >= 7) out = true;
        else if (divOut) {
          // can't win division: need a wild card. Wild cards go to non-division-winners.
          const aheadNonWinners = new Set();
          // in each division (other than a guaranteed winner), teams surely ahead of t
          confDivs[c].forEach((d) => {
            const sure = divTeams[d].filter((x) => x !== t && lo[x] > hi[t]);
            // one of them could be the division winner; the rest take wild cards
            if (d === div[t]) sure.forEach((x) => aheadNonWinners.add(x));
            else sure.slice(0).sort((a, b) => lo[b] - lo[a]).slice(1).forEach((x) => aheadNonWinners.add(x));
          });
          // in own division, at least one surely-ahead team is the winner, not a wild card
          const own = divTeams[div[t]].filter((x) => x !== t && lo[x] > hi[t]);
          const wcAhead = aheadNonWinners.size - (own.length ? 1 : 0);
          if (wcAhead >= 3) out = true;
        }
        res[ids[t]] = { div: divIn ? "clinched" : divOut ? "out" : null, playoff: divIn || canCatch < 7 ? "clinched" : out ? "out" : null };
      });
      return res;
    }

    return { ids, ix, conf, div, divNames, divTeams, confDivs, games, G, actual, rating, homeWinProb, expMargin, evaluate, seedConference, compare2, simulate, marginsWithPicks, certainty, teamGames };
  }

  root.PlayoffEngine = Engine;
  if (typeof module !== "undefined") module.exports = Engine;
})(typeof self !== "undefined" ? self : this);
