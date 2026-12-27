'use strict';
const STAGES = ['Bought', 'Inspecting', 'Ready to list', 'Listed', 'Sold'];
const CHECKS = ['Glass / crystal', 'Case', 'Bezel', 'Dial and hands', 'Crown and pushers', 'Strap / bracelet', 'Clasp', 'Keeping time', 'Date / functions', 'Battery / power reserve', 'Authenticity check'];
const CHANNELS = ['', 'Website', 'Instagram', 'WhatsApp', 'Marketplace', 'In person', 'Trade', 'Other'];
const RESULTS = ['', 'Good', 'Light wear', 'Marked', 'Faulty', 'Not applicable'];
const GRADES = ['', 'Brand new', 'Like new', 'Excellent', 'Very good', 'Good', 'Fair', 'For parts or repair'];
const SPECS = [['brand', 'Brand'], ['model', 'Model / collection'], ['reference', 'Reference'], ['serial', 'Serial (private)'], ['barcode', 'Barcode'],
  ['movement', 'Movement', ['', 'Automatic', 'Manual', 'Quartz', 'Solar', 'Kinetic', 'Digital', 'Smart']], ['caliber', 'Caliber'], ['caseSize', 'Case size (mm)'], ['caseMaterial', 'Case material'],
  ['dial', 'Dial colour'], ['band', 'Strap / bracelet'], ['crystal', 'Glass'], ['water', 'Water resistance'], ['year', 'Year'], ['gender', 'For', ['', 'Men', 'Women', 'Unisex']]];
const DEFAULTS = { id: 'settings', fx: { AED: 1, USD: 3.6725, HKD: 0.4708, EUR: 0, GBP: 0, CHF: 0, JPY: 0 }, vat: 0.05, target: 0.45, floor: 0.15, syncUrl: '', syncKey: '', seq: 0, aiKey: '', aiModel: 'gemini-3.5-flash-lite', aiSearch: true };

let watches = [], settings, view = { name: 'list', stage: 'All', q: '', tab: 'buy', period: 'all' }, urls = [];
const $ = s => document.querySelector(s);
const esc = xml;
const num = v => Number(v) || 0;
const uid = () => crypto.randomUUID();
const money = v => v == null ? '–' : 'AED ' + Math.round(v).toLocaleString('en');
const today = () => new Date().toLocaleDateString('en-CA');
const toast = m => { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => t.style.display = 'none', 4500); };

/* Costing: same rules as the accounts workbook */
function cost(w) {
  const b = w.buy, rate = (w.stage === 'Sold' && w.sale?.rate) || settings.fx[b.currency] || 0, price = num(b.price);
  if (!price || !rate) return null;
  return price * rate * (1 + num(b.premium) / 100) + num(b.shipping) + num(b.customs) + num(b.service) + num(b.other);
}
const margin = w => { const c = cost(w), net = num(w.list.price) / (1 + settings.vat); return c == null || !net ? null : (net - c) / net; };
const suggested = w => { const c = cost(w); return c == null ? null : Math.ceil(c * (1 + settings.vat) / (1 - settings.target) / 10) * 10; };
const listingPhotos = w => w.photos.filter(p => p.kind !== 'ref');

/* Sales: profit is the sale price without VAT, less landed cost and selling fees */
function profit(w) {
  const c = cost(w), price = num(w.sale?.price);
  return c == null || !price ? null : price / (1 + (w.sale.vat ?? settings.vat)) - c - num(w.sale.fees);
}
const daysBetween = (from, to) => from && to ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 864e5)) : null;
function freeze(w) { // fix the rate and VAT on the day it is sold, release them if it comes back
  if (w.stage !== 'Sold') { if (w.sale) { delete w.sale.rate; delete w.sale.vat; } return; }
  w.sale ||= {};
  w.sale.rate ||= settings.fx[w.buy.currency] || 0;
  w.sale.vat ??= settings.vat;
}
const needsRate = w => num(w.buy.price) && !(w.stage === 'Sold' && w.sale?.rate) && !settings.fx[w.buy.currency] ? w.buy.currency : '';

function missing(w) { // what stops this watch being listed
  const m = [];
  if (cost(w) == null) m.push('cost');
  if (!w.specs.brand) m.push('brand');
  if (!w.specs.reference && !w.specs.model) m.push('reference or model');
  if (!w.inspect.grade) m.push('condition grade');
  if (CHECKS.some(c => !w.inspect.checks[c])) m.push('full inspection');
  if (!listingPhotos(w).length) m.push('photo');
  if (!w.list.title) m.push('title');
  if (!w.list.description) m.push('description');
  if (!num(w.list.price)) m.push('selling price');
  return m;
}

function blank() {
  const n = 1 + watches.reduce((a, w) => Math.max(a, num((w.sku.match(/^W(\d+)/) || [])[1])), 0);
  return { id: uid(), sku: 'W' + String(n).padStart(4, '0') + '-' + Math.random().toString(36).slice(2, 4).toUpperCase(), stage: 'Bought', created: Date.now(), updatedAt: Date.now(), dirty: 1,
    buy: { date: today(), source: '', currency: 'AED', price: '', premium: '', shipping: '', customs: '', service: '', other: '' },
    sale: {}, specs: {}, inspect: { grade: '', box: false, papers: false, checks: {}, notes: '' },
    list: { title: '', description: '', price: '', category: '', webadorId: '' }, photos: [] };
}
async function save(w) { w.updatedAt = Date.now(); w.dirty = 1; await DB.put('watches', w); syncSoon(); }
async function reload() { watches = (await DB.all('watches')).filter(w => !w.deleted).sort((a, b) => b.created - a.created); }
const current = () => watches.find(w => w.id === view.id);

/* Listing writer: only states what was recorded */
function writeListing(w) {
  const s = w.specs, i = w.inspect;
  const title = [s.brand, s.model, s.reference, [s.caseSize && s.caseSize + 'mm', s.movement].filter(Boolean).join(' '), s.dial && s.dial + ' Dial'].filter(Boolean).join(' - ');
  const rows = SPECS.filter(([k]) => !['serial', 'barcode'].includes(k) && s[k]).map(([k, l]) => `${l.replace(' (mm)', '')}: ${s[k]}${k === 'caseSize' ? ' mm' : ''}`);
  const bad = CHECKS.filter(c => ['Light wear', 'Marked', 'Faulty'].includes(i.checks[c])).map(c => `${c}: ${i.checks[c].toLowerCase()}`);
  const inBox = i.box && i.papers ? 'Comes with box and papers.' : i.box ? 'Comes with box, no papers.' : i.papers ? 'Comes with papers, no box.' : 'Watch only, no box or papers.';
  const inspected = CHECKS.every(c => i.checks[c]);
  return { title, description: [
    [s.brand, s.model, s.reference].filter(Boolean).join(' ') + (s.gender ? ` for ${s.gender.toLowerCase()}.` : '.'),
    s.about,
    i.grade && `Condition: ${i.grade}.`,
    bad.length ? 'Please note:\n- ' + bad.join('\n- ') : inspected && 'No wear or faults noted at inspection.',
    i.notes, inBox, rows.length && 'Specifications:\n- ' + rows.join('\n- ')
  ].filter(Boolean).join('\n\n') };
}

/* Screens */
const field = (path, label, value, type = 'text', options) => options
  ? `<label>${label}<select data-f="${path}">${options.map(o => `<option ${o === (value || '') ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`
  : `<label>${label}<input data-f="${path}" type="${type}" ${type === 'number' ? 'step="any" inputmode="decimal"' : ''} value="${esc(value ?? '')}"></label>`;

async function thumb(p) { const r = p && await DB.get('photos', p.id); if (!r) return ''; const u = URL.createObjectURL(r.blob); urls.push(u); return u; }

async function render() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  const m = $('#main');
  if (view.name === 'watch' && current()) return renderWatch(m, current());
  if (view.name === 'settings') return renderSettings(m);
  if (view.name === 'export') return renderExport(m);
  if (view.name === 'overview') return renderOverview(m);
  const q = view.q.toLowerCase();
  const shown = watches.filter(w => (view.stage === 'All' || w.stage === view.stage) && (!q || [w.sku, w.specs.brand, w.specs.model, w.specs.reference, w.list.title].join(' ').toLowerCase().includes(q)));
  const items = await Promise.all(shown.slice(0, 100).map(async w => {
    const img = await thumb(listingPhotos(w)[0]), miss = missing(w);
    return `<button class="item" data-open="${w.id}">${img ? `<img src="${img}" alt="">` : '<span class="ph"></span>'}
      <span style="flex:1"><b>${esc(w.list.title || [w.specs.brand, w.specs.model].filter(Boolean).join(' ') || 'New watch')}</b>
      <span class="mute">${esc(w.sku)} · cost ${money(cost(w))} · price ${w.list.price ? money(num(w.list.price)) : '–'}</span>
      ${w.stage === 'Sold' && profit(w) == null ? '<br><span class="bad">Needs: sale price or cost</span>' : ''}
      ${w.stage !== 'Sold' && w.stage !== 'Listed' && miss.length ? `<br><span class="mute">Needs: ${miss.slice(0, 3).join(', ')}${miss.length > 3 ? '…' : ''}</span>` : ''}</span>
      <span class="tag">${w.stage}</span></button>`;
  }));
  m.innerHTML = `<input id="q" placeholder="Search brand, reference, SKU" value="${esc(view.q)}">
    <div class="chips">${['All', ...STAGES].map(s => `<button data-stage="${s}" class="${view.stage === s ? 'on' : ''}">${s} (${s === 'All' ? watches.length : watches.filter(w => w.stage === s).length})</button>`).join('')}</div>
    ${items.join('') || '<div class="card">No watches here yet. Press <b>+ Bought a watch</b>, or bring in your current stock from Settings.</div>'}
    ${shown.length > 100 ? `<p class="mute">Showing 100 of ${shown.length}. Search to narrow.</p>` : ''}`;
}

async function renderWatch(m, w) {
  const tab = view.tab;
  let body = '';
  if (tab === 'buy') body = `<div class="card"><h3>Purchase</h3><div class="grid">
    ${field('buy.date', 'Date bought', w.buy.date, 'date')}${field('buy.source', 'Bought from', w.buy.source)}
    ${field('buy.currency', 'Currency', w.buy.currency, 'text', Object.keys(settings.fx))}${field('buy.price', 'Price paid', w.buy.price, 'number')}
    ${field('buy.premium', 'Buyer premium %', w.buy.premium, 'number')}${field('buy.shipping', 'Shipping (AED)', w.buy.shipping, 'number')}
    ${field('buy.customs', 'Customs (AED)', w.buy.customs, 'number')}${field('buy.service', 'Service / repair (AED)', w.buy.service, 'number')}
    ${field('buy.other', 'Other (AED)', w.buy.other, 'number')}</div></div>`;
  if (tab === 'specs') {
    const refs = await Promise.all(w.photos.filter(p => p.kind === 'ref').map(photoFigure));
    body = `<div class="card"><h3>Scanner</h3><div class="row">
      <button class="primary" data-act="ai">Look up with AI</button><label class="btn">Scan caseback, tag or card<input type="file" accept="image/*" capture="environment" data-photo="ref" hidden></label>
      <button data-act="match">Fill from my records</button><button data-act="search">Search reference online</button></div>
      <p class="mute">A barcode is read automatically where the device supports it. <b>Look up with AI</b> sends the scan photos and specs (not the serial field) to Google Gemini and needs internet and your key. Check what it fills in.</p>
      <div class="photos">${refs.join('')}</div></div>
      <div class="card"><h3>Specifications</h3><div class="grid">${SPECS.map(([k, l, o]) => field('specs.' + k, l, w.specs[k], 'text', o)).join('')}</div></div>`;
  }
  if (tab === 'inspect') body = `<div class="card"><h3>Inspection</h3>
    ${CHECKS.map(c => `<div class="check"><span>${c}</span><select data-check="${c}" aria-label="${c}">${RESULTS.map(r => `<option ${r === (w.inspect.checks[c] || '') ? 'selected' : ''}>${r}</option>`).join('')}</select></div>`).join('')}
    <div class="grid" style="margin-top:12px">${field('inspect.grade', 'Condition grade', w.inspect.grade, 'text', GRADES)}
    <label><input type="checkbox" data-f="inspect.box" ${w.inspect.box ? 'checked' : ''}> Box included</label>
    <label><input type="checkbox" data-f="inspect.papers" ${w.inspect.papers ? 'checked' : ''}> Papers included</label></div>
    <label style="margin-top:10px">Notes shown to buyers<textarea data-f="inspect.notes">${esc(w.inspect.notes)}</textarea></label></div>`;
  if (tab === 'listing') {
    const pics = await Promise.all(listingPhotos(w).map(photoFigure));
    body = `<div class="card"><h3>Photos</h3><div class="row">
      <label class="btn primary">Take photo<input type="file" accept="image/*" capture="environment" data-photo="listing" hidden></label>
      <label class="btn">Choose files<input type="file" accept="image/*" multiple data-photo="listing" hidden></label></div>
      <div class="photos" style="margin-top:10px">${pics.join('')}</div></div>
      <div class="card"><h3>Website listing</h3><button class="primary" data-act="write">Write title and description</button>
      <label style="margin-top:10px">Title<input data-f="list.title" value="${esc(w.list.title)}"></label>
      <label style="margin-top:10px">Description<textarea data-f="list.description" style="min-height:260px">${esc(w.list.description)}</textarea></label>
      <div class="grid" style="margin-top:10px">${field('list.price', 'Selling price (AED, incl. VAT)', w.list.price, 'number')}${field('list.category', 'Website category', w.list.category)}${field('list.webadorId', 'Webador ID (after listing)', w.list.webadorId)}</div>
      <div id="suggest">${suggestHtml(w)}</div></div>`;
  }
  if (tab === 'sale') {
    const s = w.sale || {};
    body = `<div class="card"><h3>Sale</h3>${w.stage !== 'Sold' ? '<p class="mute">Entering a sale price marks this watch as Sold.</p>' : ''}<div class="grid">
    ${field('sale.price', 'Sold for (AED, incl. VAT)', s.price, 'number')}${field('sale.date', 'Date sold', s.date, 'date')}
    ${field('sale.channel', 'Sold through', s.channel, 'text', CHANNELS)}${field('sale.fees', 'Selling fees (AED)', s.fees, 'number')}</div></div>`;
  }
  m.innerHTML = `<div class="row"><h2 style="margin-right:auto" id="heading">${headingHtml(w)}</h2>
      <select data-f="stage" style="width:auto" aria-label="Stage">${STAGES.map(s => `<option ${s === w.stage ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div class="card" id="status">${statusHtml(w)}</div>
    <div class="chips">${[['buy', '1. Buy'], ['specs', '2. Specs'], ['inspect', '3. Inspect'], ['listing', '4. Listing'], ['sale', '5. Sale']].map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    ${body}<button class="bad" data-act="delete">Delete this watch</button>`;
}
const headingHtml = w => `${esc(w.sku)} ${esc(w.specs.brand || '')} ${esc(w.specs.model || '')}`;
const suggestHtml = w => suggested(w) ? `<p>Suggested for your target margin: <button data-act="useprice">${money(suggested(w))}</button></p>` : '';
function statusHtml(w) {
  const rate = needsRate(w);
  const askRate = rate ? `<br><label class="bad">Cost needs an exchange rate: 1 ${esc(rate)} in AED<input data-f="s.fx.${esc(rate)}" type="number" step="any" inputmode="decimal"></label>` : '';
  if (w.stage === 'Sold') {
    const p = profit(w), days = daysBetween(w.buy.date, w.sale?.date);
    return `Cost <b>${money(cost(w))}</b> · Sold <b>${num(w.sale?.price) ? money(num(w.sale.price)) : '–'}</b> · Profit <b class="${p != null && p < 0 ? 'bad' : 'ok'}">${money(p)}</b>${days == null ? '' : ` · ${days} days to sell`}
      ${num(w.sale?.price) ? '' : '<br><span class="bad">Add the sale price on the Sale tab.</span>'}${askRate}`;
  }
  const miss = missing(w), mg = margin(w), low = mg != null && mg < settings.floor;
  return `Cost <b>${money(cost(w))}</b> · Price <b>${w.list.price ? money(num(w.list.price)) : '–'}</b> · Margin <b class="${low ? 'bad' : ''}">${mg == null ? '–' : Math.round(mg * 100) + '%'}</b>
    ${low ? '<span class="bad"> below your floor</span>' : ''}<br>
    ${miss.length ? `<span class="${['Ready to list', 'Listed'].includes(w.stage) ? 'bad' : 'mute'}">Before listing: ${miss.join(', ')}</span>` : '<span class="ok">Ready to list.</span>'}${askRate}`;
}
/* Redraw only the figures, so typing and tabbing between fields is not interrupted */
function refresh(w) {
  $('#status').innerHTML = statusHtml(w); $('#heading').innerHTML = headingHtml(w);
  if ($('#suggest')) $('#suggest').innerHTML = suggestHtml(w);
  $('[data-f="stage"]').value = w.stage;
}

/* Overview: money tied up in stock, and what sales have earned */
const AGES = [[30, '0–30 days'], [60, '31–60 days'], [90, '61–90 days'], [Infinity, 'Over 90 days']];
const sum = (list, fn) => list.reduce((a, x) => a + (fn(x) || 0), 0);
const table = (head, rows) => `<div class="scroll"><table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`;
function totals(list) { // only sales with both a price and a cost count towards money figures
  const done = list.filter(w => profit(w) != null);
  const net = sum(done, w => num(w.sale.price) / (1 + (w.sale.vat ?? settings.vat))), gain = sum(done, profit);
  const days = done.map(w => daysBetween(w.buy.date, w.sale.date)).filter(d => d != null);
  return { n: done.length, revenue: sum(done, w => num(w.sale.price)), gain, margin: net ? Math.round(gain / net * 100) + '%' : '–', days: days.length ? Math.round(sum(days, d => d) / days.length) : '–' };
}
function grouped(list, keyOf) {
  const groups = new Map();
  for (const w of list) {
    const label = (keyOf(w) || '').trim() || 'Not recorded', key = label.toLowerCase();
    if (!groups.has(key)) groups.set(key, { label, list: [] });
    groups.get(key).list.push(w);
  }
  return [...groups.values()].map(g => ({ label: g.label, ...totals(g.list) })).filter(g => g.n).sort((a, b) => b.gain - a.gain)
    .map(g => [esc(g.label), g.n, money(g.gain), g.margin, g.days]);
}
function renderOverview(m) {
  const stock = watches.filter(w => w.stage !== 'Sold'), noCost = stock.filter(w => cost(w) == null).length;
  const age = w => daysBetween(w.buy.date, today()) ?? 0;
  const ages = AGES.map(([max, label], i) => { const l = stock.filter(w => age(w) <= max && age(w) > (i ? AGES[i - 1][0] : -1)); return [label, l.length, money(sum(l, cost))]; });
  const oldest = [...stock].sort((a, b) => age(b) - age(a)).slice(0, 5);
  const from = view.period === 'month' ? today().slice(0, 7) : view.period === 'year' ? today().slice(0, 4) : '';
  const sold = watches.filter(w => w.stage === 'Sold' && (w.sale?.date || '').startsWith(from)), t = totals(sold);
  const undated = watches.filter(w => w.stage === 'Sold' && !w.sale?.date).length;
  const gaps = sold.length - t.n + (from ? undated : 0);
  const head = ['', 'Sold', 'Profit', 'Margin', 'Avg days'];
  m.innerHTML = `<h2>Stock</h2>
    <div class="stats"><div class="card"><span class="mute">Watches in stock</span><b>${stock.length}</b></div>
      <div class="card"><span class="mute">Money tied up</span><b>${money(sum(stock, cost))}</b></div></div>
    ${noCost ? `<p class="bad">${noCost} watch(es) in stock have no cost yet and are not in the money figures.</p>` : ''}
    <div class="card"><h3>Age since purchase</h3>${table(['Age', 'Watches', 'Cost'], ages)}</div>
    ${oldest.length ? `<div class="card"><h3>Oldest in stock</h3>${oldest.map(w => `<button class="item" data-open="${esc(w.id)}"><span style="flex:1"><b>${headingHtml(w)}</b><span class="mute">${age(w)} days · cost ${money(cost(w))}</span></span><span class="tag">${w.stage}</span></button>`).join('')}</div>` : ''}
    <h2>Sales</h2>
    <div class="chips">${[['month', 'This month'], ['year', 'This year'], ['all', 'All time']].map(([k, l]) => `<button data-period="${k}" class="${view.period === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="stats"><div class="card"><span class="mute">Sold</span><b>${t.n}</b></div>
      <div class="card"><span class="mute">Revenue (incl. VAT)</span><b>${money(t.revenue)}</b></div>
      <div class="card"><span class="mute">Profit</span><b class="${t.gain < 0 ? 'bad' : ''}">${money(t.gain)}</b></div>
      <div class="card"><span class="mute">Margin</span><b>${t.margin}</b></div>
      <div class="card"><span class="mute">Average days to sell</span><b>${t.days}</b></div></div>
    ${gaps ? `<p class="bad">${gaps} sold watch(es) are missing a sale price, date or cost and are not counted. <button data-act="showsold">Show sold watches</button></p>` : ''}
    ${t.n ? `<div class="card"><h3>By where you bought</h3>${table(head, grouped(sold, w => w.buy.source))}</div>
    <div class="card"><h3>By where you sold</h3>${table(head, grouped(sold, w => w.sale.channel))}</div>` : ''}`;
}
async function photoFigure(p) { return `<figure><img src="${await thumb(p)}" alt="watch photo"><button data-rm="${p.id}">Remove</button></figure>`; }

function renderExport(m) {
  const marked = watches.filter(w => w.stage === 'Ready to list'), ready = marked.filter(w => !missing(w).length), held = marked.filter(w => missing(w).length);
  const lookup = watches.filter(w => w.photos.some(p => p.kind === 'ref') || (w.specs.reference && !w.specs.movement));
  m.innerHTML = `<div class="card"><h3>Website listing sheet</h3><p>${ready.length} watch(es) are <b>Ready to list</b>. One click gives a zip with the Excel sheet and the photos.</p>
    ${held.length ? `<p class="bad">Left out until fixed:<br>${held.map(w => `${esc(w.sku)}: ${missing(w).join(', ')}`).join('<br>')}</p>` : ''}
    <div class="row"><button class="primary" data-act="export">Export listing sheet</button><button data-act="listed">Mark these as Listed</button></div></div>
    <div class="card"><h3>Sales sheet</h3><p>Every sold watch with cost, price, fees and profit.</p><button data-act="sales">Export sales</button></div>
    <div class="card"><h3>Specs help from Claude</h3><p>${lookup.length} watch(es) have a scan photo or a reference without specs.</p>
    <div class="row"><button data-act="ask">Download request for Claude</button><label class="btn">Load Claude's answer<input type="file" accept=".json" data-file="answer" hidden></label></div></div>`;
}
function renderSettings(m) {
  m.innerHTML = `<div class="card"><h3>Money</h3><div class="grid">
    ${field('s.vat', 'VAT (0.05 = 5%)', settings.vat, 'number')}${field('s.target', 'Target margin', settings.target, 'number')}${field('s.floor', 'Floor margin', settings.floor, 'number')}
    ${Object.keys(settings.fx).filter(c => c !== 'AED').map(c => field('s.fx.' + c, `1 ${c} in AED`, settings.fx[c] || '', 'number')).join('')}</div></div>
    <div class="card"><h3>AI lookup (Google Gemini)</h3><p class="mute">Create a key in Google AI Studio and paste it here. It stays on this device only. Google may charge per use; check their price list.</p>
    <div class="grid">${field('s.aiKey', 'Gemini API key', settings.aiKey, 'password')}${field('s.aiModel', 'Model', settings.aiModel)}
    <label><input type="checkbox" data-f="s.aiSearch" ${settings.aiSearch ? 'checked' : ''}> Let it search the web (more accurate, may cost more)</label></div></div>
    <div class="card"><h3>Sync between phone and computer</h3><p class="mute">Paste the address and key from your Google Drive sync (see READ ME). Without them the app still works on this device.</p>
    <div class="grid">${field('s.syncUrl', 'Sync address', settings.syncUrl)}${field('s.syncKey', 'Sync key', settings.syncKey, 'password')}</div><p><button data-act="sync">Sync now</button></p></div>
    <div class="card"><h3>Data</h3><div class="row"><button data-act="backup">Save a backup file</button>
    <label class="btn">Load backup or current stock<input type="file" accept=".json" data-file="backup" hidden></label></div></div>`;
}

/* Photos */
async function shrink(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }), k = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
}
async function addPhotos(w, files, kind) {
  for (const f of files) {
    const id = uid();
    await DB.put('photos', { id, blob: await shrink(f), dirty: 1 });
    w.photos.push({ id, kind });
    if (kind === 'ref' && 'BarcodeDetector' in window) {
      try { const [code] = await new BarcodeDetector().detect(await createImageBitmap(f)); if (code) { w.specs.barcode = code.rawValue; toast('Barcode read: ' + code.rawValue); } } catch { /* no barcode */ }
    }
  }
  await save(w); render();
}

/* Files */
const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); };
const toData = blob => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
const fromData = async d => (await fetch(d)).blob();
const bytes = async blob => new Uint8Array(await blob.arrayBuffer());

async function exportSheet() {
  const ready = watches.filter(w => w.stage === 'Ready to list' && !missing(w).length);
  if (!ready.length) return toast('No complete watch is marked Ready to list.');
  const rows = [['SKU', 'Product name', 'Description', 'Price AED', 'Stock', 'Category', 'Condition', ...SPECS.filter(([k]) => k !== 'serial').map(s => s[1]), 'Box', 'Papers', 'Photos']];
  const files = [];
  for (const w of ready) {
    const names = [];
    for (const [i, p] of listingPhotos(w).entries()) {
      const r = await DB.get('photos', p.id); if (!r) continue;
      names.push(`photos/${w.sku}-${i + 1}.jpg`); files.push({ name: names.at(-1), data: await bytes(r.blob) });
    }
    rows.push([w.sku, w.list.title, w.list.description, num(w.list.price), 1, w.list.category, w.inspect.grade,
      ...SPECS.filter(([k]) => k !== 'serial').map(([k]) => w.specs[k] || ''), w.inspect.box ? 'Yes' : 'No', w.inspect.papers ? 'Yes' : 'No', names.join('; ')]);
  }
  files.unshift({ name: `DAR-listings-${today()}.xlsx`, data: await bytes(xlsx(rows)) });
  download(zip(files), `DAR-listings-${today()}.zip`);
  toast(`${ready.length} watch(es) exported.`);
}
function exportSales() {
  const sold = watches.filter(w => w.stage === 'Sold');
  if (!sold.length) return toast('No watch is marked Sold.');
  const round = v => v == null ? '' : Math.round(v * 100) / 100;
  const rows = [['SKU', 'Brand', 'Model', 'Reference', 'Date bought', 'Bought from', 'Date sold', 'Sold through', 'Days to sell', 'Cost AED', 'Sold AED incl. VAT', 'Fees AED', 'Profit AED']];
  for (const w of sold) rows.push([w.sku, w.specs.brand, w.specs.model, w.specs.reference, w.buy.date, w.buy.source, w.sale?.date, w.sale?.channel,
    daysBetween(w.buy.date, w.sale?.date) ?? '', round(cost(w)), num(w.sale?.price) || '', num(w.sale?.fees), round(profit(w))]);
  download(xlsx(rows, 'Sales'), `DAR-sales-${today()}.xlsx`);
}
async function askClaude() {
  const list = watches.filter(w => w.photos.some(p => p.kind === 'ref') || (w.specs.reference && !w.specs.movement));
  if (!list.length) return toast('Nothing needs a lookup.');
  const files = [], request = [];
  for (const w of list) {
    const photos = [];
    for (const [i, p] of w.photos.filter(p => p.kind === 'ref').entries()) {
      const r = await DB.get('photos', p.id); if (!r) continue;
      photos.push(`${w.sku}-ref${i + 1}.jpg`); files.push({ name: photos.at(-1), data: await bytes(r.blob) });
    }
    const { serial, ...specs } = w.specs;
    request.push({ id: w.id, sku: w.sku, specs, photos });
  }
  files.unshift({ name: 'request.json', data: JSON.stringify({ instructions: 'For each watch read the photos and reference, check the specs against reliable sources, and return answer.json as [{"id":..., "specs":{' + SPECS.map(s => s[0]).join(',') + '}}]. Leave out anything you cannot confirm.', watches: request }, null, 1) });
  download(zip(files), `DAR-lookup-${today()}.zip`);
}
async function loadAnswer(file) {
  const list = JSON.parse(await file.text()); let n = 0;
  for (const a of list) {
    const w = watches.find(x => x.id === a.id); if (!w) continue;
    for (const [k] of SPECS) if (a.specs?.[k] && !w.specs[k]) w.specs[k] = String(a.specs[k]); // never overwrite what you typed
    await save(w); n++;
  }
  toast(`Specs filled for ${n} watch(es). Please check them.`); render();
}
async function backup() {
  const photos = [];
  for (const p of await DB.all('photos')) photos.push({ id: p.id, data: await toData(p.blob) });
  download(new Blob([JSON.stringify({ app: 'dar-watch-desk', watches: await DB.all('watches'), photos })], { type: 'application/json' }), `DAR-backup-${today()}.json`);
}
async function loadBackup(file) {
  const d = JSON.parse(await file.text());
  if (d.app !== 'dar-watch-desk') return toast('That is not a DAR Watch Desk file.');
  for (const p of d.photos || []) if (p.data.startsWith('data:image/')) await DB.put('photos', { id: p.id, blob: await fromData(p.data), dirty: 1 });
  let n = 0;
  for (const w of d.watches) { const old = await DB.get('watches', w.id); if (!old || old.updatedAt < w.updatedAt) { await DB.put('watches', { ...w, dirty: 1 }); n++; } }
  await reload(); toast(`${n} watch record(s) loaded.`); render();
}

/* AI lookup with the owner's own Gemini key */
async function aiLookup(w) {
  if (!settings.aiKey) throw new Error('add your Gemini key in Settings first');
  if (!navigator.onLine) throw new Error('you are offline');
  const scans = w.photos.filter(p => p.kind === 'ref').slice(-3), { serial, about, ...known } = w.specs;
  if (!scans.length && !known.reference) throw new Error('scan the caseback or type the reference first');
  const parts = [{ text: `Identify this watch from the photos and the details below. Reply with JSON only: {${SPECS.filter(s => s[0] !== 'serial').map(s => `"${s[0]}"`).join(',')},"about"}. "caseSize" is a number in mm. "movement" is one of Automatic, Manual, Quartz, Solar, Kinetic, Digital, Smart. "gender" is Men, Women or Unisex. "about" is at most two factual sentences about this model, with nothing about its condition. Use an empty string for anything you are not sure of. Details: ${JSON.stringify(known)}` }];
  for (const p of scans) { const r = await DB.get('photos', p.id); if (r) parts.push({ inline_data: { mime_type: 'image/jpeg', data: (await toData(r.blob)).split(',')[1] } }); }
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.aiModel)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.aiKey },
    body: JSON.stringify({ contents: [{ parts }], ...(settings.aiSearch && { tools: [{ google_search: {} }] }) })
  });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error?.message || res.status);
  const text = (out.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  const found = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  let n = 0;
  for (const k of [...SPECS.map(s => s[0]), 'about']) if (k !== 'serial' && found[k] && !w.specs[k]) { w.specs[k] = String(found[k]); n++; } // never overwrite what you typed
  await save(w); toast(`AI filled ${n} field(s). Please check them.`);
}

/* Sync through the owner's Google Drive (sync.gs) */
let syncing = false, syncTimer;
const syncSoon = () => { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(false), 4000); };
async function call(body) {
  const r = await fetch(settings.syncUrl, { method: 'POST', body: JSON.stringify({ key: settings.syncKey, ...body }) });
  const j = await r.json(); if (j.error) throw new Error(j.error); return j;
}
async function sync(loud) {
  if (!settings.syncUrl || !settings.syncKey) return loud && toast('Add the sync address and key first.');
  if (!navigator.onLine || syncing) return loud && toast(syncing ? 'Already syncing.' : 'Offline: will sync later.');
  syncing = true;
  try {
    for (const p of (await DB.all('photos')).filter(p => p.dirty)) { await call({ action: 'putPhoto', id: p.id, data: await toData(p.blob) }); await DB.put('photos', { ...p, dirty: 0 }); }
    const out = (await DB.all('watches')).filter(w => w.dirty);
    const res = await call({ action: 'sync', since: settings.seq, watches: out.map(({ dirty, ...w }) => w) });
    for (const w of out) { const now = await DB.get('watches', w.id); if (now.updatedAt === w.updatedAt) await DB.put('watches', { ...now, dirty: 0 }); }
    for (const w of res.watches) {
      const old = await DB.get('watches', w.id);
      if (!old || old.updatedAt < w.updatedAt) await DB.put('watches', { ...w, dirty: 0 });
      for (const p of w.deleted ? [] : w.photos) if (!(await DB.get('photos', p.id))) {
        const got = await call({ action: 'getPhoto', id: p.id });
        await DB.put('photos', { id: p.id, blob: await fromData(got.data), dirty: 0 });
      }
    }
    settings.seq = res.seq; await DB.put('meta', settings); await reload();
    if (!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) render();
    if (loud) toast('Synced.');
  } catch (e) { if (loud) toast('Sync failed: ' + e.message); }
  finally { syncing = false; }
}

/* Events */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-go],[data-open],[data-tab],[data-stage],[data-period],[data-act],[data-rm]'); if (!b) return;
  const d = b.dataset, w = current();
  if (d.go) view.name = d.go;
  else if (d.open) Object.assign(view, { name: 'watch', id: d.open, tab: 'buy' });
  else if (d.tab) view.tab = d.tab;
  else if (d.stage) view.stage = d.stage;
  else if (d.period) view.period = d.period;
  else if (d.act === 'showsold') Object.assign(view, { name: 'list', stage: 'Sold', q: '' });
  else if (d.act === 'sales') return exportSales();
  else if (d.rm) { w.photos = w.photos.filter(p => p.id !== d.rm); await save(w); }
  else if (d.act === 'new') { const n = blank(); await save(n); await reload(); Object.assign(view, { name: 'watch', id: n.id, tab: 'buy' }); }
  else if (d.act === 'delete') { if (!confirm(`Delete ${w.sku}?`)) return; w.deleted = true; await save(w); await reload(); view.name = 'list'; }
  else if (d.act === 'write') { if ((w.list.title || w.list.description) && !confirm('Replace the current title and description?')) return; Object.assign(w.list, writeListing(w)); await save(w); }
  else if (d.act === 'useprice') { w.list.price = suggested(w); await save(w); }
  else if (d.act === 'match') {
    const ref = (w.specs.reference || '').trim().toLowerCase(), code = w.specs.barcode;
    const hit = watches.find(x => x.id !== w.id && ((ref && (x.specs.reference || '').trim().toLowerCase() === ref) || (code && x.specs.barcode === code)));
    if (!hit) return toast('No earlier watch with that reference or barcode.');
    for (const [k] of SPECS) if (k !== 'serial' && !w.specs[k]) w.specs[k] = hit.specs[k];
    await save(w); toast('Filled from ' + hit.sku);
  }
  else if (d.act === 'search') { const q = [w.specs.brand, w.specs.reference || w.specs.barcode].filter(Boolean).join(' '); if (!q) return toast('Type the brand and reference first.'); window.open('https://www.google.com/search?q=' + encodeURIComponent(q + ' watch specifications'), '_blank', 'noopener'); return; }
  else if (d.act === 'ai') { b.disabled = true; b.textContent = 'Looking up…'; try { await aiLookup(w); } catch (x) { toast('AI lookup failed: ' + x.message); } }
  else if (d.act === 'export') return exportSheet();
  else if (d.act === 'ask') return askClaude();
  else if (d.act === 'backup') return backup();
  else if (d.act === 'sync') return sync(true);
  else if (d.act === 'listed') { const r = watches.filter(x => x.stage === 'Ready to list' && !missing(x).length); if (!r.length || !confirm(`Mark ${r.length} watch(es) as Listed?`)) return; for (const x of r) { x.stage = 'Listed'; await save(x); } }
  render();
});
document.addEventListener('change', async e => {
  const t = e.target, w = current();
  if (t.dataset.photo) return addPhotos(w, [...t.files], t.dataset.photo);
  if (t.dataset.file) { try { await (t.dataset.file === 'answer' ? loadAnswer : loadBackup)(t.files[0]); } catch (x) { toast('Could not read that file.'); } t.value = ''; return; }
  if (t.dataset.check) { w.inspect.checks[t.dataset.check] = t.value; if (w.stage === 'Bought') w.stage = 'Inspecting'; await save(w); return render(); }
  const path = t.dataset.f; if (!path) return;
  const value = t.type === 'checkbox' ? t.checked : t.value;
  if (path.startsWith('s.')) {
    const k = path.slice(2);
    if (k.startsWith('fx.')) settings.fx[k.slice(3)] = num(value);
    else settings[k] = ['vat', 'target', 'floor'].includes(k) ? num(value) : typeof value === 'string' ? value.trim() : value;
    if (k === 'syncUrl' || k === 'syncKey') settings.seq = 0;
    await DB.put('meta', settings);
    if (view.name === 'watch' && w) { freeze(w); if (w.stage === 'Sold') await save(w); refresh(w); }
    return;
  }
  if (path === 'stage') {
    if ((value === 'Ready to list' || value === 'Listed') && missing(w).length) { toast('Cannot list yet. Missing: ' + missing(w).join(', ')); return render(); }
    if (value === 'Sold') { view.tab = 'sale'; (w.sale ||= {}).date ||= today(); }
    w.stage = value;
  } else {
    const [a, b] = path.split('.'); (w[a] ||= {})[b] = value;
    if (path === 'buy.currency' && w.sale) delete w.sale.rate;
    if (path === 'sale.price' && num(value) && w.stage !== 'Sold') { w.stage = 'Sold'; w.sale.date ||= today(); }
  }
  freeze(w);
  await save(w);
  if (path === 'stage') return render();
  if (path === 'sale.price' && w.sale.date) $('[data-f="sale.date"]').value = w.sale.date;
  refresh(w);
});
document.addEventListener('input', e => { if (e.target.id === 'q') { view.q = e.target.value; clearTimeout(render.t); render.t = setTimeout(async () => { await render(); const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 250); } });

const online = () => { $('#net').textContent = navigator.onLine ? 'Online' : 'Offline, saving on this device'; if (navigator.onLine && settings) sync(false); };
addEventListener('online', online); addEventListener('offline', online);
(async () => {
  await DB.open();
  settings = { ...DEFAULTS, ...(await DB.get('meta', 'settings')) };
  await reload(); online(); render();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
})();
