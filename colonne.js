/* Podium L4C84L — mesures de la colonne de prise de mesure (IVS Activisu)
   L'agent colonne range chaque mesure dans le dossier partagé SCAN du magasin : PMS_jjmmaaaahhmm.oma + .jpg.
   - Une fois par poste : on choisit ce dossier (Chrome le mémorise ; « Autoriser à chaque visite » évite de redemander).
   - Premier passage d'un dossier client : toutes les photos de mesure s'affichent en carrousel, les plus récentes
     d'abord ; un clic sur la bonne photo importe la mesure (FIT, centrage, boxing).
   - Le dossier rouvert dans la journée (changement de verres) reprend les mesures déjà importées ou saisies.
   Les mesures et les photos restent sur le poste : rien n'est envoyé ailleurs. */
'use strict';
const Colonne = (() => {
  const DB = 'podium-colonne', MEMO = 'podium-mesures-dossiers', JOURS = 5, MAX = 40;
  const supporte = () => 'showDirectoryPicker' in window;

  /* ---------- dossier SCAN mémorisé (IndexedDB : seul endroit où Chrome garde l'accès à un dossier) ---------- */
  const idb = mode => new Promise((ok, ko) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result.transaction('kv', mode).objectStore('kv'));
    r.onerror = () => ko(r.error);
  });
  const lire = async k => { const st = await idb('readonly'); return new Promise(ok => { const q = st.get(k); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); }); };
  const ecrire = async (k, v) => { const st = await idb('readwrite'); return new Promise(ok => { const q = st.put(v, k); q.onsuccess = q.onerror = () => ok(); }); };
  async function dossier() { try { return await lire('scan'); } catch (e) { return null; } }
  async function autorise(h, demander) {
    const o = { mode: 'read' };
    try {
      if (await h.queryPermission(o) === 'granted') return true;
      return demander ? await h.requestPermission(o) === 'granted' : false;
    } catch (e) { return false; }
  }

  /* ---------- lecture des mesures ---------- */
  const dec = new TextDecoder('windows-1252');
  function champs(texte) {
    const f = {};
    for (const l of texte.split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0) f[l.slice(0, i).trim().toUpperCase()] = l.slice(i + 1).trim(); }
    return f;
  }
  const paire = v => { const [od, og] = String(v || '').split(';').map(x => x.trim()); return { od: od || '', og: og ?? od ?? '' }; };
  const fr = v => v == null || v === '' ? '' : String(v).replace('.', ',');
  function heureNom(nom) {
    const m = /^PMS_(\d{2})(\d{2})(\d{4})(\d{2})(\d{2})/i.exec(nom);
    return m ? new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5]) : null;
  }
  // La date est dans le nom des fichiers : on trie sans rien ouvrir, puis on ne lit que les MAX mesures les plus récentes,
  // plusieurs à la fois (réseau lent : lire tout le dossier SCAN prenait une dizaine de secondes).
  async function lister(h) {
    const noms = [], sansDate = [];
    for await (const [nom, e] of h.entries()) {
      if (e.kind !== 'file' || !/^pms.*\.oma$/i.test(nom)) continue;
      const quand = heureNom(nom);
      (quand ? noms : sansDate).push({ nom, e, quand });
    }
    noms.sort((a, b) => b.quand - a.quand);
    const file = [...noms.slice(0, MAX), ...sansDate], out = [];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let x; (x = file.shift());) try {
        const f = await x.e.getFile();
        out.push({ nom: x.nom, f: champs(dec.decode(await f.arrayBuffer())), quand: x.quand || new Date(f.lastModified) });
      } catch (err) {}
    }));
    out.sort((a, b) => b.quand - a.quand);
    return out.slice(0, MAX);
  }
  // photo : nom donné par la ligne _PICTURE (même dossier), sinon même nom que la mesure en .jpg
  async function photo(h, m) {
    const pic = m.f._PICTURE || '';
    const noms = [];
    if (pic && !/^https?:/i.test(pic)) noms.push(pic.split(/[\\/]/).pop());
    noms.push(m.nom.replace(/\.oma$/i, '.jpg'));
    for (const n of noms) {
      try { return URL.createObjectURL(await (await h.getFileHandle(n)).getFile()); } catch (e) {}
    }
    return '';
  }

  /* ---------- import dans Podium ---------- */
  const jour = d => d.toDateString();
  function libelle(d) {
    const hier = new Date(); hier.setDate(hier.getDate() - 1);
    const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    if (jour(d) === jour(new Date())) return `Aujourd'hui ${hm}`;
    if (jour(d) === jour(hier)) return `Hier ${hm}`;
    return `${d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })} ${hm}`;
  }
  function importer(m) {
    const f = m.f, dvo = paire(f.BVD), cro = paire(f._ERC_BVD);
    const alt = { dvo: dvo.od ? { dvod: fr(dvo.od), dvog: fr(dvo.og) } : null, cro: num(cro.od) > 0 && num(cro.og) > 0 ? { crod: fr(cro.od), crog: fr(cro.og) } : null };
    // mesures FIT (le code CVP reste saisi à la main)
    for (const id of ['dvod', 'dvog', 'crod', 'crog']) delete S.mes[id];
    S.alt = alt.cro ? 'cro' : 'dvo'; // DCRO mesurée par la colonne : prioritaire ; sinon DVO
    Object.assign(S.mes, alt[S.alt] || {});
    if (f.PANTO) S.mes.panto = fr(f.PANTO);
    if (f.ZTILT) S.mes.galbe = fr(f.ZTILT);
    if (f._HEADCAPE) S.mes.cap = fr(f._HEADCAPE);
    // centrage et boxing
    const vl = paire(f.IPD), vp = paire(f.NPD), ht = paire(f.OCHT);
    S.mon = {
      'ecVL.od': fr(vl.od), 'ecVL.og': fr(vl.og), 'ecVP.od': fr(vp.od), 'ecVP.og': fr(vp.og), 'haut.od': fr(ht.od), 'haut.og': fr(ht.og),
      boxA: fr(f.HBOX), boxB: fr(f.VBOX), pont: fr(f.DBL), typeMonture: f._FRAMETYPE || '',
    };
    S.colonne = { ...(S.colonne || {}), etat: 'importee', alt };
    S.mesSource = { type: 'colonne', fichier: m.nom, label: libelle(m.quand), par: f._SALENAME || '' };
    buildMesures(); renderEntry(); memoriser();
    toast(`Mesure de la colonne importée (${libelle(m.quand)})`);
  }

  /* ---------- mémoire des dossiers du jour (le collaborateur rouvre Podium pour changer de verres) ---------- */
  const cle = () => S?.ctx?.client ? [S.ctx.magasin || '', S.ctx.client, jour(new Date())].join('|') : null;
  const memos = () => { try { return JSON.parse(localStorage.getItem(MEMO) || '{}'); } catch (e) { return {}; } };
  let tMemo = null;
  function memoriser() {
    clearTimeout(tMemo);
    tMemo = setTimeout(() => {
      const k = cle(); if (!k) return;
      const all = memos(), lim = Date.now() - JOURS * 864e5;
      for (const [x, v] of Object.entries(all)) if (!v.t || v.t < lim) delete all[x];
      all[k] = { t: Date.now(), mes: S.mes, alt: S.alt, mon: S.mon, mesSource: S.mesSource, colonne: S.colonne };
      try { localStorage.setItem(MEMO, JSON.stringify(all)); } catch (e) {}
    }, 300);
  }
  function nouveauDossier() {
    renderColSrc(); // le magasin vient d'être reconnu : colonne activée ou non
    const k = cle(), m = k && memos()[k];
    if (m) {
      Object.assign(S, { mes: m.mes || S.mes, alt: m.alt || S.alt, mon: m.mon || {}, mesSource: m.mesSource || null, colonne: m.colonne || null });
      buildMesures(); renderEntry();
      // mesure de la colonne déjà importée : on la reprend ; sinon le carrousel s'ouvre (mesure prise depuis, fenêtre fermée trop vite…)
      if (S.mesSource?.type === 'colonne') { toast('Mesures de ce dossier reprises'); return; }
    }
    ouvrir(false);
  }

  /* ---------- suivi (export Google Sheets) ---------- */
  function stat() {
    const saisies = visibleMes().filter(m => !m.track && num(S.mes[m.id]) != null && !isDefault(m)).length;
    const etat = S.colonne?.etat;
    return {
      priseMesures: S.mesSource?.type === 'colonne' ? 'Colonne' : saisies ? 'Saisie manuelle' : 'Carton rouge',
      mesureColonne: etat === 'importee' ? 'Importée' : etat === 'ignoree' ? `Non retenue (${S.colonne.n} proposée${S.colonne.n > 1 ? 's' : ''})`
        : etat === 'vide' ? 'Aucune mesure trouvée' : etat === 'non-regle' ? 'Dossier SCAN non réglé' : etat === 'refus' ? 'Accès au dossier non autorisé' : etat === 'sans-colonne' ? 'Poste sans colonne' : '',
    };
  }

  /* ---------- fenêtre : réglage du dossier, puis carrousel des photos ---------- */
  let urls = [], liste = [], parCarte = {}, choisie = '', tour = 0; // tour : change à chaque fermeture, une lecture en cours est alors abandonnée
  const dlg = () => $('#colonneDlg');
  function fermer() { tour++; const d = dlg(); if (d) { d.hidden = true; d.innerHTML = ''; } urls.forEach(u => u !== choisie && URL.revokeObjectURL(u)); urls = []; liste = []; parCarte = {}; }
  function cadre(corps) {
    const d = dlg(); d.hidden = false;
    d.innerHTML = `<div class="col-box" role="dialog" aria-modal="true" aria-label="Mesures de la colonne">${corps}</div>`;
    return d;
  }
  const etat = (e, n) => { S.colonne = { ...(S.colonne || {}), etat: e, n }; memoriser(); };

  const SANS = 'podium-colonne-poste';
  async function ouvrir(manuel) {
    if (!supporte()) { if (manuel) toast('Ce navigateur ne permet pas de lire le dossier des mesures (utilisez Chrome).'); return; }
    const h = await dossier(); aDossier = !!h;
    if (!manuel && !active()) { etat('sans-colonne'); return; }
    if (!h) {
      etat('non-regle');
      cadre(`<div class="col-top"><div><h3>Mesures de la colonne : réglage du poste</h3>
          <small>À faire une seule fois sur ce poste.</small></div><button class="col-x" data-col="fermer" title="Plus tard">×</button></div>
        <div class="col-aide">
          <p>Choisissez le dossier <b>SCAN</b> où arrivent les mesures de la colonne. Dans la fenêtre qui s'ouvre, collez son chemin dans la barre d'adresse (par exemple <code>\\\\172.16.12.100\\scan</code>), validez puis cliquez sur <b>Sélectionner un dossier</b>.</p>
          <p>Chrome demande ensuite l'autorisation de lire le dossier : choisissez <b>Autoriser à chaque visite</b> si la question est posée.</p>
        </div>
        <div class="col-bot"><button class="btn primary" data-col="choisir">Choisir le dossier SCAN</button><button class="btn" data-col="fermer">Plus tard</button></div>
        <p class="col-note">Colonne en panne ou absente ? Roue ⚙ du cadre Mesures : « Je n'ai pas de colonne ».</p>`);
      return;
    }
    if (!await autorise(h, false)) {
      cadre(`<div class="col-top"><div><h3>Mesures de la colonne</h3><small>Dossier « ${esc(h.name)} »</small></div><button class="col-x" data-col="fermer">×</button></div>
        <div class="col-aide"><p>Chrome demande votre accord pour lire les mesures de la colonne. Choisissez <b>Autoriser à chaque visite</b> : la question ne sera plus posée.</p></div>
        <div class="col-bot"><button class="btn primary" data-col="autoriser">Afficher les mesures</button><button class="btn" data-col="aucune">Saisie manuelle</button><button class="link" data-col="choisir">Changer de dossier</button></div>`);
      return;
    }
    await carrousel(h, manuel);
  }

  // attente pendant la lecture du dossier SCAN : la règle et les flèches tournent, le picto du centre change à chaque quart de tour
  const oeil = k => `<path d="M${-44 * k} 0C${-24 * k} ${-34 * k} ${24 * k} ${-34 * k} ${44 * k} 0C${24 * k} ${34 * k} ${-24 * k} ${34 * k} ${-44 * k} 0Z"/>`;
  const pupille = (r, p) => `<circle r="${r}"/><circle class="pl" r="${p}"/><circle class="rf" cx="${p * .45}" cy="${-p * .45}" r="${p * .36}"/>`;
  const COINS = '<path d="M-40 -24V-36H-28M28 -36H40V-24M40 24V36H28M-28 36H-40V24"/>';
  const PICTOS = [
    oeil(1) + pupille(17, 9),
    COINS + oeil(.86) + pupille(14, 7.5),
    '<circle r="32"/><path d="M0 -39V-25M0 25V39M-39 0H-25M25 0H39"/>' + oeil(.46) + '<circle class="pl" r="6"/>',
    oeil(1) + '<circle r="18"/><path d="M-8 0L-2 6.5L8.5 -6"/>',
    '<rect x="-39" y="-36" width="78" height="56" rx="5"/><path d="M-39 10H39M-7 20L-10 34M7 20L10 34M-19 35H19"/><g transform="translate(0,-13)">' + oeil(.58) + '<circle r="8.5"/><circle class="pl" r="3.6"/></g>',
    COINS + oeil(.8) + pupille(13, 7) + '<path d="M0 -40V-33M0 33V40"/>'];
  function attente() {
    cadre(`<div class="col-att" role="status"><svg viewBox="-90 -90 180 180" aria-hidden="true">
        <g class="att-regle"><path d="M-42 57V72H42V57M-28 72V63M-14 72V63M0 72V63M14 72V63M28 72V63"/><path d="M-70 -14V-42M-78 -34L-70 -42L-62 -34M-70 14V42M-78 34L-70 42L-62 34"/></g>
        ${PICTOS.map((p, i) => `<g class="att-oeil" style="animation-delay:${(i * .9 - 5.4).toFixed(1)}s">${p}</g>`).join('')}</svg>
      <p>Importation des mesures depuis la colonne en cours<span class="att-pt"><i>.</i><i>.</i><i>.</i></span></p>
      <button class="link" data-col="fermer">Saisie manuelle</button></div>`);
  }
  // photo lue et décodée (4 s au plus) : les premières tuiles s'affichent avec leur photo
  const prete = u => Promise.race([(async () => { const i = new Image(); i.src = u; try { await i.decode(); } catch (e) {} })(), new Promise(ok => setTimeout(ok, 4000))]);

  async function carrousel(h, manuel) {
    fermer(); const moi = tour;
    attente();
    let lues;
    try { lues = await lister(h); if (moi !== tour) return; liste = lues; }
    catch (e) { if (moi !== tour) return; cadre(`<div class="col-top"><div><h3>Dossier des mesures inaccessible</h3><small>${esc(h.name)} : ${esc(e.message)}</small></div><button class="col-x" data-col="fermer">×</button></div>
      <div class="col-aide"><p>Le dossier SCAN ne répond pas (poste éteint, réseau ?). Saisissez les mesures à la main ou réessayez.</p></div>
      <div class="col-bot"><button class="btn primary" data-col="reessayer">Réessayer</button><button class="btn" data-col="aucune">Saisie manuelle</button><button class="link" data-col="choisir">Changer de dossier</button></div>`); return; }
    if (!liste.length) {
      etat('vide', 0);
      if (!manuel) { fermer(); toast('Aucune mesure de la colonne dans le dossier SCAN : saisissez les mesures.'); return; }
      cadre(`<div class="col-top"><div><h3>Aucune mesure dans le dossier</h3><small>Dossier « ${esc(h.name)} »</small></div><button class="col-x" data-col="fermer">×</button></div>
        <div class="col-aide"><p>Aucune mesure de la colonne n'est arrivée dans ce dossier ces derniers jours.</p></div>
        <div class="col-bot"><button class="btn" data-col="fermer">Fermer</button><button class="link" data-col="choisir">Changer de dossier</button></div>`);
      return;
    }
    const AVANT = 4, vues = {};
    await Promise.all(liste.slice(0, AVANT).map(async (m, i) => { const u = await photo(h, m); vues[i] = u; if (u) await prete(u); }));
    if (moi !== tour) { Object.values(vues).forEach(u => u && URL.revokeObjectURL(u)); return; }
    const client = norm(S.ctx?.client || '');
    cadre(`<div class="col-top"><div><h3>Choisissez la mesure de votre client</h3>
        <small>${liste.length} mesure${liste.length > 1 ? 's' : ''} · les plus récentes d'abord · dossier « ${esc(h.name)} »</small></div>
        <button class="col-x" data-col="fermer" title="Fermer">×</button></div>
      <div class="col-car"><button class="col-nav" data-col="prec" aria-label="Précédentes">‹</button>
        <div class="col-track">${liste.map((m, i) => {
          const nom = [m.f.CLIENT, m.f._FNCLIENT].filter(Boolean).join(' ');
          const meme = client && m.f.CLIENT && client.includes(norm(m.f.CLIENT));
          return `<button class="col-card${meme ? ' meme' : ''}" data-i="${i}">
            <div class="col-ph"><span class="col-load">…</span></div>
            <div class="col-meta"><b>${esc(libelle(m.quand))}</b>${nom ? `<span>${esc(nom)}</span>` : '<span class="muted">Sans nom</span>'}${m.f._SALENAME ? `<em>Mesure prise par ${esc(m.f._SALENAME)}</em>` : ''}${meme ? '<i>Même nom que le dossier</i>' : ''}</div></button>`;
        }).join('')}</div>
        <button class="col-nav" data-col="suiv" aria-label="Plus anciennes">›</button></div>
      <div class="col-bot"><button class="btn" data-col="aucune">Aucune de ces mesures : saisie manuelle</button><button class="link" data-col="choisir">Changer de dossier SCAN</button></div>`);
    // photos chargées après l'affichage, dans l'ordre (les plus récentes d'abord)
    for (const [i, m] of lues.entries()) {
      const u = i in vues ? vues[i] : await photo(h, m); if (moi !== tour) { if (u && !urls.includes(u)) URL.revokeObjectURL(u); return; }
      const ph = $(`.col-card[data-i="${i}"] .col-ph`, dlg()); if (!ph) return;
      if (u) { urls.push(u); parCarte[i] = u; ph.innerHTML = `<img src="${u}" alt="">`; } else { ph.classList.add('sans'); ph.innerHTML = resume(m.f); }
    }
  }
  // carte sans photo : les mesures elles-mêmes permettent de reconnaître le client
  function resume(f) {
    const pr = (v, u = '') => { const x = paire(v); return x.od ? `${fr(x.od)}${x.og !== x.od ? ' / ' + fr(x.og) : ''}${u}` : '—'; };
    const cro = paire(f._ERC_BVD), aCro = num(cro.od) > 0 && num(cro.og) > 0;
    const l = [aCro ? ['CRO', pr(f._ERC_BVD)] : ['DVO', pr(f.BVD)], ['Écart VL', pr(f.IPD)], ['Hauteur', pr(f.OCHT)], ['Panto · galbe', [f.PANTO, f.ZTILT].map(v => v ? fr(v) + '°' : '—').join(' · ')],
      ['Monture A · B · D', [f.HBOX, f.VBOX, f.DBL].map(v => v ? fr(v) : '—').join(' · ')]];
    return `<div class="col-sum"><small>Photo absente : mesures</small>${l.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>`;
  }
  const norm = t => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

  async function choisirDossier() {
    try {
      const h = await window.showDirectoryPicker({ id: 'podium-scan', mode: 'read' });
      await ecrire('scan', h);
      toast(`Dossier des mesures enregistré sur ce poste : « ${h.name} »`);
      await carrousel(h, true);
    } catch (e) { if (e.name !== 'AbortError') toast('Dossier non enregistré : ' + e.message); }
  }

  document.addEventListener('click', async e => {
    if (!e.target.closest('#colonneDlg')) return;
    const card = e.target.closest('.col-card');
    if (card) {
      const m = liste[+card.dataset.i], u = parCarte[card.dataset.i] || '';
      if (choisie && choisie !== u) URL.revokeObjectURL(choisie);
      choisie = u; fermer(); if (m) importer(m); return;
    }
    const a = e.target.closest('[data-col]')?.dataset.col; if (!a) return;
    if (a === 'choisir') return choisirDossier();
    if (a === 'autoriser' || a === 'reessayer') { const h = await dossier(); if (h && await autorise(h, true)) return carrousel(h, true); etat('refus'); return toast('Accès au dossier non autorisé : saisissez les mesures à la main.'); }
    if (a === 'prec' || a === 'suiv') { const t = $('.col-track', dlg()); t.scrollBy({ left: (a === 'suiv' ? 1 : -1) * t.clientWidth * 0.8, behavior: 'smooth' }); return; }
    if (a === 'aucune' || a === 'fermer') {
      if (S.colonne?.etat !== 'importee' && S.mesSource?.type !== 'colonne' && liste.length) etat('ignoree', liste.length);
      fermer();
    }
  });
  /* ---------- roue ⚙ du cadre Mesures : poste sans colonne (panne…), dossier SCAN ---------- */
  // Import activé par magasin (Paramètres › Magasins) ; magasin non reconnu : seulement si le dossier SCAN est déjà réglé sur ce poste
  let aDossier = false;
  dossier().then(h => { aDossier = !!h; if (h && cfg) renderColSrc(); });
  const magasinOk = () => { const st = storeOf(); return st ? !!st.colonne : aDossier; };
  const active = () => magasinOk() && localStorage.getItem(SANS) !== 'aucune';
  async function reglages() {
    const pop = $('#mesPop'), h = await dossier();
    if (!magasinOk()) {
      pop.innerHTML = `<div class="gp-row"><span><b>Import de la colonne non activé</b><small>${storeOf() ? `Magasin ${esc(storeOf().name)}` : 'Magasin non reconnu'} : les mesures se saisissent à la main. L'import s'active dans Paramètres › Magasins.</small></span></div>`;
      return;
    }
    pop.innerHTML = `<label class="gp-row"><input type="checkbox" id="sansCol" ${active() ? '' : 'checked'}> <span><b>Je n'ai pas de colonne</b><small>Colonne en panne ou absente : Podium ne propose plus les photos de mesure sur ce poste.</small></span></label>
      <div class="gp-row gp-dir"><span><small>Dossier des mesures</small><b>${h ? esc(h.name) : 'non réglé'}</b></span>
        <button class="link" data-gear="dossier" ${active() && supporte() ? '' : 'disabled'}>${h ? 'Changer' : 'Choisir'}</button></div>`;
  }
  function ouvrirReglages(v) {
    const pop = $('#mesPop'), g = $('#mesGear'); if (!pop) return;
    pop.hidden = !v; g.setAttribute('aria-expanded', v); g.classList.toggle('on', v);
    if (v) reglages();
  }
  document.addEventListener('click', e => {
    if (e.target.closest('#mesGear')) return ouvrirReglages($('#mesPop').hidden);
    if (e.target.closest('[data-gear="dossier"]')) { ouvrirReglages(false); return choisirDossier(); }
    if (e.target.isConnected && !e.target.closest('#mesPop')) ouvrirReglages(false);
  });
  document.addEventListener('change', e => {
    if (e.target.id !== 'sansCol') return;
    if (e.target.checked) { localStorage.setItem(SANS, 'aucune'); if (S.mesSource?.type !== 'colonne') etat('sans-colonne'); fermer(); toast('Poste sans colonne : saisie manuelle des mesures.'); }
    else { localStorage.removeItem(SANS); if (S.colonne?.etat === 'sans-colonne') S.colonne = null; toast('Colonne réactivée : les photos de mesure seront proposées à l’ouverture des dossiers.'); }
    const b = $('[data-gear="dossier"]'); if (b) b.disabled = !active() || !supporte();
    renderColSrc();
  });
  document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; ouvrirReglages(false); if (dlg() && !dlg().hidden) $('[data-col="fermer"]', dlg())?.click(); });

  // photo de la mesure retenue (session en cours) : affichée près des formes types pour comparer
  const photoChoisie = () => S.mesSource?.type === 'colonne' ? choisie : '';
  // photo en fichier (Blob) pour la fiche client MyEasyOptic
  async function photoFichier() {
    if (S.mesSource?.type !== 'colonne') return null;
    let u = photoChoisie();
    if (!u) { // dossier rouvert : la photo est relue dans le dossier SCAN (même nom que la mesure)
      const h = await dossier(); if (!h || !await autorise(h, false)) return null;
      u = await photo(h, { nom: S.mesSource.fichier, f: {} }); if (!u) return null;
      choisie = u;
    }
    const blob = await (await fetch(u)).blob();
    return { blob, nom: (S.mesSource.fichier || 'mesure').replace(/\.oma$/i, '.jpg'), type: blob.type || 'image/jpeg' };
  }
  return { ouvrir, fermer, nouveauDossier, memoriser, stat, active, photoChoisie, photoFichier };
})();
