// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 WIFI-X
// WECRAWL - "connect": one small window where a person picks the networks WE-Crawl may read with their account, and
// leaves the others closed. Each button opens the network's own sign-in page in a pop-up. The window knows nothing of
// what is typed there: the program sees, from outside, that a session appeared, and turns the row green.
import fs from 'node:fs';

/** The marks of the networks, from Simple Icons (CC0 1.0). They belong to their owners and only name them here. */
const MARKS = {
  LinkedIn: ['#0a66c2', 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z'],
  X: ['#000', 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z'],
  Facebook: ['#0866ff', 'M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z'],
  Instagram: ['#d6246c', 'M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077'],
  Threads: ['#000', 'M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z'],
  TikTok: ['#000', 'M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z'],
  Reddit: ['#ff4500', 'M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z'],
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The WIFI-X logo and the word CRAWL, cut out of the official image: taken from the page that has them, never drawn again. */
let brand = null;
function brandPieces() {
  if (brand) return brand;
  const text = fs.readFileSync(new URL('./live.html', import.meta.url), 'utf8');
  const imgs = [...text.matchAll(/<img class="(word|x|dot|w1|w2|w3)"[^>]*>/g)].map((m) => m[0]).join('');
  brand = { imgs, crawl: (/--crawl:\s*(url\([^)]*\))/.exec(text) || ['', 'none'])[1] };
  return brand;
}

const WORDS = {
  en: { title: 'Connect your social networks?', ask: 'Choose the ones WE-Crawl may read with your account. The others stay closed.',
    need: (n) => `The page you asked for is on ${n}. The others are up to you.`,
    go: 'Connect', on: 'Connected', off: 'Disconnect', wait: 'Sign in\u2026', done: 'Done', later: 'Not now', soon: (s) => `Reading in ${s} s`,
    risk: 'The rules of these networks forbid automated reading. Your account could be restricted or suspended, even if you read little. It is your account and your decision.', more: 'What happens to your account and your password',
    small: ['You type your password on the site of the network itself. WE-Crawl never sees it.', 'You stay signed in on this computer only, for as long as the network allows. \u201cDisconnect\u201d erases it.', 'WE-Crawl reads one page at a time, slowly, and only the pages you ask for. It does not hide. This lowers the risk; it does not remove it.',
      'What you read may be private or about other people. Do not publish it or build lists of people with it without the right to do so.', 'WE-Crawl is free software, without warranty. WIFI-X has no link with these networks and cannot restore an account.'] },
  fr: { title: 'Voulez-vous connecter vos r\u00e9seaux sociaux\u00a0?', ask: 'Choisissez ceux que WE-Crawl peut lire avec votre compte. Les autres restent ferm\u00e9s.',
    need: (n) => `La page demand\u00e9e est sur ${n}. Les autres, c\u2019est au choix.`,
    go: 'Connecter', on: 'Connect\u00e9', off: 'D\u00e9connecter', wait: 'Connectez-vous\u2026', done: 'Termin\u00e9', later: 'Pas maintenant', soon: (s) => `Lecture dans ${s} s`,
    risk: 'Les r\u00e8gles de ces r\u00e9seaux interdisent la lecture automatique. Votre compte pourrait \u00eatre limit\u00e9 ou suspendu, m\u00eame si vous lisez peu. C\u2019est votre compte et votre d\u00e9cision.', more: 'Ce que deviennent votre compte et votre mot de passe',
    small: ['Vous tapez votre mot de passe sur le site du r\u00e9seau lui-m\u00eame. WE-Crawl ne le voit jamais.', 'Vous restez connect\u00e9 sur cet ordinateur seulement, aussi longtemps que le r\u00e9seau le permet. \u00ab D\u00e9connecter \u00bb efface tout.', 'WE-Crawl lit une page \u00e0 la fois, lentement, et seulement celles que vous demandez. Il ne se cache pas. Le risque est r\u00e9duit, pas supprim\u00e9.',
      'Ce que vous lisez peut \u00eatre priv\u00e9 ou concerner d\u2019autres personnes. Ne le publiez pas et n\u2019en faites pas de fichier de personnes sans en avoir le droit.', 'WE-Crawl est un logiciel libre, sans garantie. WIFI-X n\u2019a aucun lien avec ces r\u00e9seaux et ne peut pas r\u00e9tablir un compte.'] },
  nl: { title: 'Wilt u uw sociale netwerken verbinden?', ask: 'Kies welke WE-Crawl met uw account mag lezen. De andere blijven gesloten.',
    need: (n) => `De gevraagde pagina staat op ${n}. De andere kiest u zelf.`,
    go: 'Verbinden', on: 'Verbonden', off: 'Verbreken', wait: 'Meld u aan\u2026', done: 'Klaar', later: 'Niet nu', soon: (s) => `Leest over ${s} s`,
    risk: 'De regels van deze netwerken verbieden automatisch lezen. Uw account kan beperkt of opgeschort worden, ook als u weinig leest. Het is uw account en uw beslissing.', more: 'Wat er met uw account en wachtwoord gebeurt',
    small: ['U typt uw wachtwoord op de site van het netwerk zelf. WE-Crawl ziet het nooit.', 'U blijft alleen op deze computer aangemeld, zolang het netwerk het toelaat. \u201cVerbreken\u201d wist alles.', 'WE-Crawl leest \u00e9\u00e9n pagina tegelijk, traag, en alleen de pagina\u2019s die u vraagt. Het verbergt zich niet. Dat verkleint het risico, maar neemt het niet weg.',
      'Wat u leest kan priv\u00e9 zijn of over anderen gaan. Publiceer het niet en maak er geen lijsten van personen mee zonder dat u dat mag.', 'WE-Crawl is vrije software, zonder garantie. WIFI-X heeft geen band met deze netwerken en kan geen account herstellen.'] },
};

export const STYLE = `
*{box-sizing:border-box;margin:0}[hidden]{display:none!important}
body{min-height:100vh;background:#fff;color:#1b2329;font:15px/1.45 "Segoe UI",system-ui,sans-serif;display:flex;flex-direction:column}
header{background:#0086cd;height:76px;flex:none;display:flex;align-items:center;gap:14px;padding:0 24px}
.logo{position:relative;width:116px;aspect-ratio:644/244;flex:none}.logo img{position:absolute;display:block}
.crawl{height:14px;aspect-ratio:10.756;background:#fff;-webkit-mask:var(--crawl) 0 0/100% 100% no-repeat;mask:var(--crawl) 0 0/100% 100% no-repeat}
main{padding:24px 24px 20px;flex:1;display:flex;flex-direction:column}
h1{font-size:23px;line-height:1.2;font-weight:600;letter-spacing:-.01em;text-wrap:balance}.ask{color:#51606b;margin:6px 0 14px}
a,button,summary{font:inherit}a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid #8cc9ea;outline-offset:2px;border-radius:8px}
.small{margin-top:14px;font-size:11.5px;line-height:1.45;color:#5b6871}.small li{margin-top:6px}.small ul{padding-left:16px}summary{cursor:pointer;margin-top:6px;color:#0072b0}
.main{background:#0072b0;color:#fff;border:1px solid #0072b0;border-radius:8px;height:36px;padding:0 16px;font-weight:600;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;transition:background-color 150ms,transform 120ms}
.main:hover{background:#005f94}.main:active{transform:scale(.97)}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;

const LIST_STYLE = `
.nets{list-style:none;padding:0;border-top:1px solid #e4e9ec}.nets li{display:flex;align-items:center;gap:12px;height:52px;border-bottom:1px solid #e4e9ec}
.nets svg{width:22px;height:22px;flex:none}.nets b{font-weight:600;flex:1}
.nets .go{background:#fff;color:#0072b0;border:1px solid #b9c7d0;border-radius:8px;height:34px;min-width:112px;padding:0 14px;font-weight:600;cursor:pointer;transition:background-color 150ms,border-color 150ms,transform 120ms}
.nets .go:hover{background:#eef7fc;border-color:#0072b0}.nets .go:active{transform:scale(.97)}
.nets .first .go{background:#0072b0;border-color:#0072b0;color:#fff}.nets .first .go:hover{background:#005f94}
.nets .waiting .go,.nets .first.waiting .go{background:#fff;border-color:transparent;color:#51606b;padding:0}
.on{display:none;align-items:center;gap:6px;color:#13783f;font-weight:600}.on svg{width:16px;height:16px}.off{display:none;background:none;border:0;color:#5b6871;font-size:13px;text-decoration:underline;text-underline-offset:2px;cursor:pointer;padding:6px 0 6px 6px}
.connected .go{display:none!important}.connected .on{display:flex;animation:in 260ms cubic-bezier(.23,1,.32,1)}.connected .off{display:block}
@keyframes in{from{opacity:0;transform:scale(.9)}}
.end{display:flex;align-items:center;justify-content:flex-end;gap:14px;margin-top:16px;color:#51606b}.end .main{min-width:112px}.end .main.later{background:#fff;color:#1b2329;border-color:#b9c7d0}.end .main.later:hover{background:#f3f6f8}`;

export const head = (style) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width"><title>WE-Crawl</title><style>:root{--crawl:${brandPieces().crawl}}${style}</style></head><body><header><div class="logo" role="img" aria-label="WIFI-X">${brandPieces().imgs}</div><div class="crawl" role="img" aria-label="Crawl"></div></header>`;
/** Shows the part written in the language of WECRAWL_SPEAK, or of the browser. */
export const speak = () => `var l=('${(process.env.WECRAWL_SPEAK || '').replace(/[^a-z]/gi, '').toLowerCase()}'||navigator.language||'en').slice(0,2),m=document.querySelector('main[lang="'+l+'"]')||document.querySelector('main[lang="en"]');document.querySelectorAll('main').forEach(function(x){x.hidden=x!==m});document.documentElement.lang=m.lang;try{moveTo(Math.max(0,(screen.availWidth-outerWidth)/2),Math.max(0,(screen.availHeight-outerHeight)/2))}catch(e){}`;

/** The window with every network. asked: the one the wanted page is on, put first. */
export function connectPage(networks, asked = '') {
  const order = [...networks].sort((a, b) => (b.name === asked) - (a.name === asked));
  const row = (n, w) => `<li data-net="${esc(n.name)}"${n.name === asked ? ' class="first"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="${MARKS[n.name][0]}" d="${MARKS[n.name][1]}"/></svg><b>${esc(n.name)}</b>` +
    `<button class="go" data-to="${esc(n.login)}" aria-label="${esc(`${w.go} ${n.name}`)}">${esc(w.go)}</button><span class="on" role="status"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3 8.5l3.2 3.2L13 5"/></svg>${esc(w.on)}</span><button class="off" aria-label="${esc(`${w.off} ${n.name}`)}">${esc(w.off)}</button></li>`;
  const part = ([lang, w]) => `<main lang="${lang}"${lang === 'en' ? '' : ' hidden'} data-go="${esc(w.go)}" data-wait="${esc(w.wait)}" data-done="${esc(w.done)}" data-later="${esc(w.later)}" data-soon="${esc(w.soon('#'))}"><h1>${esc(w.title)}</h1><p class="ask">${esc(asked ? w.need(asked) : w.ask)} *</p>` +
    `<ul class="nets">${order.map((n) => row(n, w)).join('')}</ul><div class="end"><span class="soon"></span><button class="main later">${esc(w.later)}</button></div>` +
    `<div class="small"><p>* ${esc(w.risk)}</p><details><summary>${esc(w.more)}</summary><ul>${w.small.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details></div></main>`;
  // The page says what was clicked in its own address (#...), which the program reads from outside; it is answered through weState.
  return `${head(STYLE + LIST_STYLE)}${Object.entries(WORDS).map(part).join('')}<script>${speak()}
var turn=0,say=function(t){location.replace('#'+t+'.'+(++turn))};
m.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var r=b.closest('li');
if(b.className==='go'){r.classList.add('waiting');b.textContent=m.dataset.wait;var W=500,H=Math.min(760,screen.availHeight-40);
window.open(b.dataset.to,'_blank','popup,noopener,width='+W+',height='+H+',left='+Math.max(0,Math.round(screenX+outerWidth/2-W/2+36))+',top='+Math.max(0,Math.round((screen.availHeight-H)/2)));say('open')}
else if(b.className==='off')say('off-'+r.dataset.net);else say('done')});
window.weState=function(s){var any=false;m.querySelectorAll('.nets li').forEach(function(r){var on=s.on.indexOf(r.dataset.net)>=0,w=s.open.indexOf(r.dataset.net)>=0,b=r.querySelector('.go');any=any||on;r.classList.toggle('connected',on);r.classList.toggle('waiting',!on&&w);b.textContent=w?m.dataset.wait:m.dataset.go});
var d=m.querySelector('.end .main');d.classList.toggle('later',!any);d.textContent=any?m.dataset.done:m.dataset.later;m.querySelector('.soon').textContent=s.left?m.dataset.soon.replace('#',s.left):''};</script></body></html>`;
}

/** After the network that was asked for is connected: how many looks (seconds) are left to connect another one. */
const LINGER = 12;
/**
 * What the program does at each look at that window: a function of { tabs, cookies } that returns
 * { end, close: which tabs, forget: a network, say: a line for the page }.
 * onChange(name, connected, already) is told of each network that opens or closes; already: it was open before the window.
 */
export function connectWatch(networks, { asked = '', busy = () => false, onChange = () => {} } = {}) {
  const on = new Set();
  const calm = new Map();
  const old = new Map();
  let first = true;
  let left = LINGER;
  let told = '';
  let heard = '';
  return ({ tabs, cookies }) => {
    const mine = (n) => cookies.filter((c) => c.name === n.cookie && n.host.test(c.domain)).map((c) => c.expires);
    const at = (n) => tabs.filter((t) => { try { return n.host.test(new URL(t).hostname); } catch { return false; } });
    const page = tabs.find((t) => /^file:/i.test(t));
    if (first) {
      first = false;
      // The one that was asked for did not let its reader in: a session it still has there is an old one.
      for (const n of networks) if (n.name === asked) old.set(n.name, new Set(mine(n))); else if (mine(n).length) { on.add(n.name); onChange(n.name, true, true); }
    }
    const out = { end: false, close: null, forget: null, say: '' };
    const said = page ? decodeURIComponent((/#(.*)\.\d+$/.exec(page) || [])[1] || '') : '';
    const fresh = page && page !== heard ? said : '';
    if (page) heard = page;
    if (fresh === 'done') return { ...out, end: true };
    if (fresh === 'open') left = LINGER;
    if (fresh.startsWith('off-')) {
      const n = networks.find((x) => x.name === fresh.slice(4));
      if (n) { on.delete(n.name); calm.delete(n.name); old.set(n.name, new Set()); out.forget = n; onChange(n.name, false); }
    }
    const closed = [];
    for (const n of networks) {
      if (n === out.forget) continue;
      if (on.has(n.name)) { closed.push(...at(n)); continue; } // a pop-up that was between two pages when its session appeared
      const before = old.get(n.name) || new Set();
      const now = mine(n);
      for (const e of before) if (!now.includes(e)) before.delete(e);
      calm.set(n.name, now.some((e) => !before.has(e)) && !at(n).some(busy) ? (calm.get(n.name) || 0) + 1 : 0);
      if (calm.get(n.name) >= 3) { on.add(n.name); closed.push(...at(n)); onChange(n.name, true); }
    }
    if (closed.length) out.close = (t) => closed.includes(t);
    const others = tabs.filter((t) => /^https?:/i.test(t) && !closed.includes(t));
    if (!page && !others.length && closed.length) return { ...out, end: true }; // the list was closed, and this was the last pop-up
    if (on.has(asked) && !others.length) { if (--left <= 0) return { ...out, end: true }; } else left = LINGER;
    const state = JSON.stringify({ on: [...on], open: networks.filter((n) => at(n).length && !closed.includes(at(n)[0])).map((n) => n.name), left: on.has(asked) && !others.length ? left : 0 });
    if (page && state !== told) { told = state; out.say = `window.weState&&weState(${state})`; }
    return out;
  };
}
