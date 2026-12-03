const form = document.querySelector('#search');
const queryInput = document.querySelector('#query');
const status = document.querySelector('#status');
const submit = document.querySelector('#submit');
const results = document.querySelector('#results');
const items = document.querySelector('#items');
const download = document.querySelector('#download');
const more = document.querySelector('#more');
const pageSize = 25;
const labels = {
  semantic: ['Semantică · engleză', 'How do powerful states justify domination?',
    'Prima căutare semantică descarcă modelul în browser (aprox. 110 MB).'],
  english: ['Lexicală · engleză', 'the strong', 'Caută cuvinte întregi sau expresii consecutive.'],
  greek: ['Lexicală · greacă veche', 'φόβος sau φοβος',
    'Caută cuvinte întregi sau expresii consecutive, cu sau fără diacritice.'],
  lemma: ['Lemă · greacă veche', 'φόβος',
    'Introdu o singură lemă. O formă poate avea mai multe analize morfologice.'],
};
const datasets = new Map();
const urn = 'urn:cts:greekLit:tlg0003.tlg001.perseus-';
const source = 'https://github.com/PerseusDL/canonical-greekLit/blob/70427323b61267cdcd0256b9b02009c23392de07/data/tlg0003/tlg001/';
let worker;
let hitsToDisplay = [];
let visible = 0;
let selected = new Set();

function load(file, type = 'json') {
  if (!datasets.has(file)) {
    datasets.set(file, fetch(new URL(file, import.meta.url)).then(response => {
      if (!response.ok) throw new Error(`Fișierul ${file} nu este disponibil.`);
      return response[type]();
    }).catch(error => {
      datasets.delete(file);
      throw error;
    }));
  }
  return datasets.get(file);
}

function words(text, greek = false) {
  if (greek) text = text.normalize('NFKD').replace(/\p{M}/gu, '');
  return text.normalize('NFKC').toLowerCase().replace(/ς/g, 'σ').match(/[\p{L}\p{N}]+/gu) ?? [];
}

function formKey(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0304\u0306]/g, '')
    .replace(/\u0300/g, '\u0301').replace(/ς/g, 'σ').normalize('NFC');
}

function lexical(corpus, query, greek) {
  const pattern = words(query, greek);
  if (!pattern.length) return [];
  const hits = [];
  for (const [index, [, english, original]] of corpus.entries()) {
    const tokens = words(greek ? original : english, greek);
    let score = 0;
    for (let start = 0; start + pattern.length <= tokens.length; start++) {
      if (pattern.every((word, offset) => word === tokens[start + offset])) score++;
    }
    if (score) hits.push([index, score]);
  }
  return hits;
}

async function lemma(query) {
  if (!/^(?:\p{Script=Greek}\p{M}*)+$/u.test(query)) {
    throw new Error('Introdu o singură lemă grecească, de exemplu φόβος.');
  }
  const lemmas = await load('lemmas.json');
  const key = formKey(query);
  if (Object.hasOwn(lemmas, key)) return lemmas[key];
  const folded = words(key, true).join(' ');
  const candidates = Object.keys(lemmas).filter(candidate => words(candidate, true).join(' ') === folded);
  if (candidates.length > 1) {
    throw new Error('Mai multe leme au această grafie. Folosește diacriticele pentru a alege dintre ' +
      candidates.map(candidate => candidate.replace(/σ$/, 'ς')).join(', ') + '.');
  }
  return lemmas[candidates[0]] ?? [];
}

function encode(query) {
  return new Promise((resolve, reject) => {
    const fail = message => {
      worker?.terminate();
      worker = undefined;
      reject(new Error(message));
    };
    worker ??= new Worker(new URL('inference.js', import.meta.url), { type: 'module' });
    worker.onerror = () => fail('Modelul semantic nu a putut fi încărcat în acest browser.');
    worker.onmessage = ({ data }) => {
      if (data.error) fail('Modelul semantic nu a putut fi rulat. ' + data.error);
      else if (data.vector) resolve(data.vector);
      else status.textContent = `Se descarcă modelul semantic · ${data.progress}%`;
    };
    worker.postMessage(query);
  });
}

async function semantic(query) {
  status.textContent = 'Se încarcă modelul și indexul semantic…';
  const [vector, [width, owners], bytes] = await Promise.all([
    encode(query), load('semantic.json'), load('semantic.bin', 'arrayBuffer'),
  ]);
  const matrix = new Float32Array(bytes);
  if (width !== vector.length || matrix.length !== width * owners.length) {
    throw new Error('Indexul semantic nu corespunde modelului.');
  }
  const scores = new Map();
  owners.forEach((index, row) => {
    let score = 0;
    for (let col = 0; col < width; col++) score += matrix[row * width + col] * vector[col];
    scores.set(index, Math.max(scores.get(index) ?? -Infinity, Math.max(-1, Math.min(1, score))));
  });
  return [...scores];
}

function element(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function sourceLink(edition) {
  const link = element('a', 'Ediția TEI');
  link.href = source + `tlg0003.tlg001.perseus-${edition}.xml`;
  return link;
}

const sentenceContexts = new WeakMap();

function buildContexts(corpus) {
  const contexts = corpus.map(() => []);
  for (const [column, locale] of [[1, 'en'], [2, 'el']]) {
    const segmenter = new Intl.Segmenter(locale, { granularity: 'sentence' });
    let first = 0;
    while (first < corpus.length) {
      const book = corpus[first][0].split('.')[0];
      let end = first + 1;
      while (end < corpus.length && corpus[end][0].startsWith(book + '.')) end++;
      const entries = corpus.slice(first, end);
      let offset = 0;
      const starts = entries.map(row => {
        const start = offset;
        offset += row[column].length + 1;
        return start;
      });
      const text = entries.map(row => row[column]).join(' ');
      const boundaries = [0];
      if (locale === 'el') {
        // Greek editions can start a new sentence in lowercase.
        const endOfSentence = /(?:(?<!\.)\.(?!\.)|[;;?!])[’”»'")\]]*(?=\s|$)/gu;
        for (const match of text.matchAll(endOfSentence)) {
          boundaries.push(match.index + match[0].length);
        }
        if (boundaries.at(-1) !== text.length) boundaries.push(text.length);
      } else {
        for (const { index, segment } of segmenter.segment(text)) {
          boundaries.push(index + segment.length);
        }
      }
      let left = 0;
      let right = 0;
      let from = 0;
      let to = 0;
      entries.forEach((row, i) => {
        const start = starts[i];
        const stop = start + row[column].length;
        while (boundaries[left + 1] <= start) left++;
        right = Math.max(right, left + 1);
        while (boundaries[right] < stop) right++;
        const begin = boundaries[left];
        const finish = boundaries[right];
        while (from < i && starts[from] + entries[from][column].length <= begin) from++;
        to = Math.max(to, i);
        while (to + 1 < entries.length && starts[to + 1] < finish) to++;
        contexts[first + i].push({
          text: text.slice(begin, finish).trim(),
          reference: from === to ? entries[from][0] : entries[from][0] + '–' + entries[to][0],
        });
      });
      first = end;
    }
  }
  return contexts;
}

function render(corpus, hits, total, mode, query) {
  items.replaceChildren();
  if (!sentenceContexts.has(corpus)) sentenceContexts.set(corpus, buildContexts(corpus));
  const contexts = sentenceContexts.get(corpus);
  hitsToDisplay = hits.map(([index, score, forms = []]) =>
    ({ row: corpus[index], context: contexts[index], score, forms, mode }));
  selected = new Set(hitsToDisplay.map(hit => hit.row[0]));
  visible = 0;
  document.querySelector('#count').textContent = hits.length === total
    ? `${total} rezultate`
    : `${hits.length} din ${total} rezultate`;
  document.querySelector('#submitted').textContent = `${labels[mode][0]} · ${query}`;
  results.hidden = hitsToDisplay.length === 0;
  download.disabled = selected.size === 0;
  showMore();
}

function showMore() {
  const end = Math.min(visible + pageSize, hitsToDisplay.length);
  for (const hit of hitsToDisplay.slice(visible, end)) {
    const [ref] = hit.row;
    const [english, original] = hit.context;
    const article = document.createElement('article');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = true;
    toggle.setAttribute('aria-label', `Include ${ref} în CSV`);
    toggle.addEventListener('change', () => {
      if (toggle.checked) selected.add(ref);
      else selected.delete(ref);
      download.disabled = selected.size === 0;
    });
    const heading = element('h3', ref + ' ');
    heading.append(toggle);
    const score = hit.mode === 'semantic' ? `Cosinus ${hit.score.toFixed(3)}` : `Apariții ${hit.score}`;
    article.append(heading, element('small', score + ' · Referință comună'));
    if (hit.forms.length) article.append(element('p', `Forme găsite · ${hit.forms.join(', ')}`));
    const parallel = document.createElement('div');
    parallel.className = 'parallel';
    for (const [title, context, lang, edition] of [
      ['Engleză · Richard Crawley', english, 'en', 'eng6'],
      ['Greacă veche · H. Stuart Jones', original, 'grc', 'grc2'],
    ]) {
      const column = document.createElement('div');
      const passage = element('p', context.text);
      passage.lang = lang;
      column.append(element('h4', title), passage);
      if (context.reference !== ref) {
        column.append(element('small', 'Context · ' + context.reference), document.createElement('br'));
      }
      column.append(sourceLink(edition));
      parallel.append(column);
    }
    article.append(parallel);
    items.append(article);
  }
  visible = end;
  more.hidden = visible >= hitsToDisplay.length;
  document.querySelector('#visible-count').textContent = `Afișate ${visible} din ${hitsToDisplay.length}. Toate rezultatele sunt selectate inițial pentru CSV.`;
}

more.addEventListener('click', showMore);

form.addEventListener('change', event => {
  if (event.target.name !== 'mode') return;
  const mode = event.target.value;
  document.querySelector('#query-label').textContent =
    mode === 'greek' || mode === 'lemma' ? 'Interogare în greacă veche' : 'Interogare în engleză';
  queryInput.placeholder = labels[mode][1];
  document.querySelector('#hint').textContent = labels[mode][2];
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const mode = form.elements.mode.value;
  const limit = form.elements.limit.value;
  const query = queryInput.value.trim();
  if (!query) return;
  submit.disabled = true;
  results.hidden = true;
  status.textContent = 'Se încarcă datele…';
  try {
    const corpus = await load('corpus.json');
    let hits;
    if (mode === 'semantic') hits = await semantic(query);
    else if (mode === 'lemma') hits = await lemma(query);
    else hits = lexical(corpus, query, mode === 'greek');
    hits.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const displayedHits = limit === 'all' ? hits : hits.slice(0, Number(limit));
    render(corpus, displayedHits, hits.length, mode, query);
    status.textContent = hits.length ? '' : 'Nu s-au găsit pasaje pentru interogarea aceasta.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

download.addEventListener('click', () => {
  const rows = [['reference', 'book', 'chapter', 'section', 'mode', 'score', 'alignment',
    'english_crawley', 'greek_jones', 'english_cts', 'greek_cts', 'source', 'license', 'matched_forms', 'english_context', 'english_context_refs', 'greek_context', 'greek_context_refs']];
  for (const { row: [ref, english, greek], context: [enContext, grContext], score, forms, mode } of hitsToDisplay) {
    if (!selected.has(ref)) continue;
    rows.push([ref, ...ref.split('.'), labels[mode][0], score, 'Referință comună', english, greek,
      urn + 'eng6:' + ref, urn + 'grc2:' + ref, 'Perseus Digital Library, Tufts University',
      'CC BY-SA 4.0', forms.join(' · '), enContext.text, enContext.reference, grContext.text, grContext.reference]);
  }
  const csv = rows.map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  link.download = 'thucydides.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
