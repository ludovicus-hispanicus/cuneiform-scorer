// lemma-check.js — finding lemmas that do not belong to their word.
//
// A lemma is stored against a position in a reading. Nothing in the data
// itself says which word that position meant, so when a reading changes by a
// way that does not carry the positions along, every lemma after the change
// sits on the wrong word and nothing notices. That is how 56 B §1 came to have
// ŠE.GIŠ.I₃ = šattu and SI.SA₂ = šūa — the lemmas of an inline variant
// "ina MU BI KI.LAM" from August — and 56 A §72 UGU = amurru, TUKUL = "ugu".
//
// Three kinds of evidence, from strongest to weakest:
//
//   - the word itself: since 9 Dec 2026 each lemma records the word it was
//     chosen for, and a position whose word has changed since is raised;
//   - the spelling: an enclitic lemma (-ma, -šu …) on a word that has no such
//     ending, or a logogram written with -ma whose lemmas lack it;
//   - the other projects: an index of every form and the lemmas chosen for it
//     in every project that publishes its lemmas to the shared folder. A lemma
//     no other occurrence of its form has, where a clear majority chose
//     another, is raised — and loudest when it is the majority's lemma of the
//     next word or the one before: that is a shift.
//
// No page code here: a project comes in as { name, sections } and the
// tokenizer as a function, so the same rules run in the scorer and in Node.
//
//   project.sections: { "<section>": [ { text, at: { "<pos>": { ids, by, word? } } } ] }
//     — one entry per reading, index 0 the main one; at may be empty.
//   tokensOf(text) → [{ text, divider }] — one per position.

(function (root) {
  'use strict';

  // A form as compared across projects: damage, brackets and editorial marks
  // do not make it another word.
  function formKey(word) {
    return String(word == null ? '' : word)
      .replace(/[#?!*\[\]⸢⸣⌈⌉<>()]/g, '')
      .replace(/\s+/g, '')
      .trim();
  }

  const lemmaKey = (ids) => (ids || []).join(' + ');
  // A break or an unread sign: no word to carry a lemma. A send leaves it
  // without one anyway; one stored there is a leftover.
  const isBreakForm = (word) => /^(\.\.\.|…|x+|X+)$/.test(formKey(word));

  // The ending of a word, as an enclitic would show it: the last syllable,
  // without its sign index and in lower case. "ZAH₂-ma" → "ma", "KI.TUŠ-šu₂" → "šu".
  function lastSyllable(word) {
    const w = formKey(word).replace(/\{[^}]*\}/g, '');
    if (!w.includes('-')) return null;
    const seg = w.split('-').pop();
    return seg.replace(/[₀-₉0-9x]+$/g, '').toLowerCase();
  }
  const firstPart = (word) => formKey(word).replace(/\{[^}]*\}/g, '').split('-')[0];
  // A logogram: written in capitals (with dots, digits, sign indices).
  const isLogogram = (part) => /^[A-ZŠṢṬĜḪ][A-ZŠṢṬĜḪ0-9₀-₉.@×&%]*$/.test(part || '');

  // What each enclitic looks like at the end of a word.
  // The independent pronouns used as demonstratives, nominative → oblique. The
  // house choice for the feminine is šuāti as well, as on eBL (MU BI = šuāti).
  const NOMINATIVE = { 'šū I': 'šuāti I', 'šī I': 'šuāti I', 'šunu I': 'šunūti I', 'šina I': 'šināti I' };
  const PREPOSITIONS = new Set(['ina I', 'ana I', 'ištu I', 'eli I', 'adi I', 'itti I', 'kīma I', 'ša I', 'aššum I', 'mala I']);

  const SUFFIX_ENDINGS = {
    '-ma I': ['ma'],
    '-šu I': ['šu', 'su', 'šú'],
    '-ša I': ['ša', 'sa'],
    '-ši I': ['ši', 'si'],
    '-šunu I': ['nu'],
    '-šina I': ['na'],
    '-ka I': ['ka'],
    '-ki I': ['ki'],
    '-ni I': ['ni'],
    '-šunūti I': ['ti'],
  };
  // The ventive is written -a, -am, -ni, -nim, or with the ending of the verb.
  const ventiveOk = (syl) => /(a|am|ni|nim|m)$/.test(syl || '');

  // Logograms that write the suffix themselves: MU.NI šumšu, DU₃.A.BI kalâšu,
  // ŠA₃.BI libbašu.
  const LOGOGRAM_SUFFIXES = {
    NI: ['-šu I', '-ni I'],
    BI: ['-šu I', '-ša I', '-šunu I', '-šina I'],
  };
  const logogramSuffixOk = (word, suffixes) => {
    const w = formKey(word).replace(/{[^}]*}/g, '');
    if (w.includes('-') || !isLogogram(w) || !w.includes('.')) return false;
    const ok = LOGOGRAM_SUFFIXES[w.split('.').pop()];
    return !!ok && suffixes.every((id) => ok.includes(id));
  };

  // What the spelling says against the lemmas. Null when nothing.
  function suffixProblem(word, ids) {
    const suffixes = (ids || []).filter((id) => /^-/.test(id));
    const syl = lastSyllable(word);
    if (suffixes.length) {
      if (syl == null) {
        if (logogramSuffixOk(word, suffixes)) return null;
        return { what: 'has ' + suffixes.join(', ') + ' but no ending to carry it', drop: suffixes };
      }
      const last = suffixes[suffixes.length - 1];
      if (last === '-am I') {
        if (!ventiveOk(syl)) return { what: 'has -am but ends in -' + syl, drop: [last] };
      } else if (SUFFIX_ENDINGS[last] && !SUFFIX_ENDINGS[last].includes(syl)) {
        return { what: 'has ' + last.replace(/ I$/, '') + ' but ends in -' + syl, drop: [last] };
      }
      return null;
    }
    // A logogram with -ma written after it: the -ma is the enclitic.
    if (syl === 'ma' && isLogogram(firstPart(word)) && (ids || []).length) {
      return { what: 'is written with -ma but its lemmas lack -ma', add: ['-ma I'] };
    }
    return null;
  }

  // ---- The index ------------------------------------------------------------

  // The wording of a reading, to know a copy of it: the same omen in another
  // project (56 B §135 is 56 A §91 word for word), or the line itself.
  const lineKey = (toks) => toks.map((t) => formKey(t.text)).join(' ');

  // form → lemmaKey → [{ project, sec, vi, pos, line }]
  function buildIndex(projects, tokensOf) {
    const index = new Map();
    for (const p of projects || []) {
      for (const [sec, readings] of Object.entries(p.sections || {})) {
        (readings || []).forEach((r, vi) => {
          if (!r || !r.at) return;
          const toks = tokensOf(r.text || '');
          const line = lineKey(toks);
          for (const [pk, e] of Object.entries(r.at)) {
            const pos = Number(pk);
            const t = toks[pos];
            if (!t || t.divider || isBreakForm(t.text) || !e || !Array.isArray(e.ids) || !e.ids.length) continue;
            const f = formKey(t.text);
            if (!f) continue;
            if (!index.has(f)) index.set(f, new Map());
            const byLemma = index.get(f);
            const k = lemmaKey(e.ids);
            if (!byLemma.has(k)) byLemma.set(k, []);
            byLemma.get(k).push({ project: p.name, sec, vi, pos, line });
          }
        });
      }
    }
    return index;
  }

  // The lemmas chosen for a form, most used first. n counts lines, not
  // occurrences: a word repeated in one line, or a line copied into another
  // project, is one piece of evidence. Counted by occurrence, 56 A §91's six
  // KUR = ēkallu and the same line in B and C vouched for each other (17×) and
  // were never raised. except: { line } leaves out every copy of that reading,
  // the reading itself included; or { project, sec, vi, pos } one place.
  function usesOf(index, form, except) {
    const byLemma = index.get(form);
    if (!byLemma) return [];
    const out = [];
    for (const [k, places] of byLemma) {
      const kept = places.filter((x) => !except || (except.line != null ? x.line !== except.line
        : !(x.project === except.project && String(x.sec) === String(except.sec) && x.vi === except.vi && x.pos === except.pos)));
      const n = new Set(kept.map((x) => x.line != null ? x.line : x.project + '|' + x.sec + '|' + x.vi)).size;
      if (n) out.push({ lemma: k, ids: k.split(' + '), n, places: kept });
    }
    return out.sort((a, b) => b.n - a.n);
  }

  // ---- The check --------------------------------------------------------------
  //
  // Items: { kind, weight, sec, vi, pos, word, ids, what, suggest?: ids[] , uses? }
  //   word     the lemma was chosen for another word than stands there now (3)
  //   shift    not this form's lemma, but the next or previous word's (3)
  //   gone     a reading that no longer exists (2)
  //   beyond   past the end of the reading, or on a divider (2)
  //   suffix   the spelling and the enclitic lemmas disagree (2)
  //   case     a nominative pronoun after a preposition and its noun (2)
  //   unknown  an id the dictionary does not have (2)
  //   outlier  no other occurrence of the form has it; most have another (1,
  //            2 when eBL does not use it for the form either)
  //   ebl      nothing here to compare with, and eBL never uses it for the form (1)
  //
  // opts.external: Map form → [lemmaKey, …] — what eBL's fragments and
  // chapters use for the form, most used first (GET /lemmas). eBL's first
  // choice silences an outlier; a lemma eBL never uses makes one louder. eBL's
  // list holds this project's own chapters too, wrong lemmas included, so a
  // lemma on it is only weak support — unless it is the first.
  //
  // opts.known(id) → bool, opts.ok(sec, vi, pos, sig) → bool (accepted before),
  // opts.only: a section number.
  function check(project, index, tokensOf, opts = {}) {
    const items = [];
    for (const [sec, readings] of Object.entries(project.sections || {})) {
      if (opts.only != null && String(opts.only) !== String(sec)) continue;
      (readings || []).forEach((r, vi) => {
        if (!r || !r.at) return;
        const toks = r.gone ? [] : tokensOf(r.text || '');
        const here = { line: lineKey(toks) };
        const majorityAt = (pos) => {
          const t = toks[pos];
          if (!t || t.divider) return null;
          const u = usesOf(index, formKey(t.text), here);
          return u.length ? u[0] : null;
        };
        for (const [pk, e] of Object.entries(r.at)) {
          const pos = Number(pk);
          const ids = (e && Array.isArray(e.ids)) ? e.ids : [];
          if (!ids.length) continue;
          const t = toks[pos];
          const word = t ? t.text : null;
          const base = { sec, vi, pos, word, ids };
          const sig = formKey(word) + '=' + lemmaKey(ids);
          if (opts.ok && opts.ok(sec, vi, pos, sig)) continue;

          if (r.gone) { items.push({ ...base, kind: 'gone', weight: 2, what: 'a lemma of a reading this section no longer has' }); continue; }
          if (!t || t.divider || isBreakForm(t.text)) {
            items.push({ ...base, kind: 'beyond', weight: 2,
              what: !t ? 'past the last word of the reading' : t.divider ? 'on a divider' : 'on a break, which is sent without a lemma' });
            continue;
          }
          const uses = usesOf(index, formKey(word), here);
          const top = uses[0] || null;
          const mine = uses.find((u) => u.lemma === lemmaKey(ids));
          const ext = opts.external ? (opts.external.get(formKey(word)) || null) : null;
          const extRank = ext ? ext.indexOf(lemmaKey(ids)) : -1;
          const eblSays = ext && ext.length
            ? (extRank === 0 ? 'eBL uses it most for ' + word
              : extRank > 0 ? 'eBL has it for ' + word + ', but uses ' + ext[0] + ' most'
                : 'eBL never uses it for ' + word + ' (' + ext.slice(0, 3).join(', ') + ')')
            : null;
          let suggest = top && top.lemma !== lemmaKey(ids) ? top.ids : null;
          if (!suggest && ext && ext.length && extRank !== 0) suggest = ext[0].split(' + ');

          if (e.word != null && formKey(e.word) !== formKey(word)) {
            items.push({ ...base, kind: 'word', weight: 3, chosenFor: e.word, uses, suggest,
              what: 'chosen for ' + e.word + ', but the word here is now ' + word });
            continue;
          }
          // A shift: this is the neighbour's lemma, not this word's.
          if (!mine && top && top.n >= 2) {
            let from = null;
            for (const d of [1, -1, 2, -2]) {
              const m = majorityAt(pos + d);
              if (m && m.n >= 2 && m.lemma === lemmaKey(ids)) { from = d; break; }
            }
            if (from != null) {
              items.push({ ...base, kind: 'shift', weight: 3, uses, suggest,
                what: 'is the lemma of the word ' + Math.abs(from) + (from > 0 ? ' after' : ' before')
                  + ' it (' + toks[pos + from].text + '); ' + word + ' is ' + top.lemma + ' in ' + top.n + ' other lines' });
              continue;
            }
          }
          const sp = suffixProblem(word, ids);
          if (sp) {
            let fix = sp.drop ? ids.filter((id) => !sp.drop.includes(id)) : ids.concat(sp.add || []);
            // The index may know better still — but only about the suffix: KI
            // is itti more often than ašru, which says nothing about this KI.
            const stem = (xs) => xs.filter((id) => !/^-/.test(id)).join(' + ');
            if (top && top.n >= 2 && stem(top.ids) === stem(ids)) {
              if (sp.drop && !top.ids.some((id) => sp.drop.includes(id))) fix = top.ids;
              if (sp.add && sp.add.every((id) => top.ids.includes(id))) fix = top.ids;
            }
            items.push({ ...base, kind: 'suffix', weight: 2, uses, suggest: fix.length ? fix : suggest, what: sp.what });
            continue;
          }
          // A demonstrative after a preposition and its noun is oblique: ina MU
          // BI is ina šatti šuāti, not šī 'she' (56 A and B had šī 19×, 9 Dec
          // 2026; eBL: šuāti 143 lines, šiāti 57, šū 40, šī 28).
          const nomAt = ids.findIndex((id) => NOMINATIVE[id]);
          if (nomAt >= 0 && pos >= 2) {
            const before = r.at[pos - 2], noun = r.at[pos - 1];
            const prep = before && Array.isArray(before.ids) && before.ids.find((id) => PREPOSITIONS.has(id));
            if (prep && noun && Array.isArray(noun.ids) && noun.ids.length && !noun.ids.some((id) => PREPOSITIONS.has(id))) {
              const fix = ids.slice();
              fix[nomAt] = NOMINATIVE[ids[nomAt]];
              items.push({ ...base, kind: 'case', weight: 2, uses, suggest: fix,
                what: 'after ' + toks[pos - 2].text + ' ' + toks[pos - 1].text + ' the pronoun is oblique: '
                  + ids[nomAt] + ' is the nominative; ' + NOMINATIVE[ids[nomAt]] + ' (ina šatti šuāti)' });
              continue;
            }
          }
          const unknown = opts.known ? ids.filter((id) => !opts.known(id)) : [];
          if (unknown.length) {
            items.push({ ...base, kind: 'unknown', weight: 2, uses, suggest, what: unknown.join(', ') + ' is not in the dictionary' });
            continue;
          }
          // eBL's own first choice is not raised on the strength of the
          // projects here alone.
          const louder = ext && ext.length && extRank < 0;
          const more = eblSays ? '; ' + eblSays : '';
          if (!mine && top && top.n >= 2 && extRank !== 0) {
            items.push({ ...base, kind: 'outlier', weight: louder ? 2 : 1, uses, ebl: ext, suggest,
              what: 'no other line has ' + word + ' = ' + lemmaKey(ids) + '; ' + top.n + ' have ' + top.lemma + more });
          } else if (mine && top && top !== mine && top.n >= 5 && mine.n * 5 <= top.n && extRank !== 0) {
            items.push({ ...base, kind: 'outlier', weight: louder ? 2 : 1, uses, ebl: ext, suggest,
              what: lemmaKey(ids) + ' for ' + word + ' in ' + mine.n + ' other line' + (mine.n === 1 ? '' : 's') + ', ' + top.lemma + ' in ' + top.n + more });
          } else if ((!top || top.n < 2) && louder) {
            items.push({ ...base, kind: 'ebl', weight: 1, uses, ebl: ext, suggest,
              what: eblSays + '; nothing in the projects to compare with' });
          }
        }
      });
    }
    return items.sort((a, b) => b.weight - a.weight
      || (parseInt(a.sec, 10) - parseInt(b.sec, 10)) || a.vi - b.vi || a.pos - b.pos);
  }

  // The signature an accepted item is kept under: the word and its lemmas. It
  // is raised again when either changes.
  const okSignature = (word, ids) => formKey(word) + '=' + lemmaKey(ids);

  const api = { formKey, lemmaKey, isBreakForm, lastSyllable, suffixProblem, buildIndex, usesOf, check, okSignature };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.LemmaCheck = api;
})(typeof window !== 'undefined' ? window : null);
