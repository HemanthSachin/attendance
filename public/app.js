// --- Config endpoints
const API_URL    = "/attendance";
const API_SSE    = "/attendance/stream";
const API_USERS  = "/users";
const API_DEV    = "/devices";

document.getElementById('year').textContent = new Date().getFullYear();

// ----- State
let cache = [];       // attendance events
let users = [];       // users list
let filtered = [];    // filtered/sorted users for grid
let selectedName = null;
let lastUsersVersion = 0;

// ----- Tabs
const liveSection    = document.getElementById('liveSection');
const historySection = document.getElementById('historySection');
const usersSection   = document.getElementById('usersSection');
const devicesSection = document.getElementById('devicesSection');

function setTab(tab){
  document.getElementById('navLive').classList.toggle('active', tab==="live");
  document.getElementById('navHistory').classList.toggle('active', tab==="history");
  document.getElementById('navUsers').classList.toggle('active', tab==="users");
  document.getElementById('navDevices').classList.toggle('active', tab==="devices");
  liveSection.style.display    = tab==="live"    ? "block" : "none";
  historySection.style.display = tab==="history" ? "grid"  : "none";
  usersSection.style.display   = tab==="users"   ? "grid"  : "none";
  devicesSection.style.display = tab==="devices" ? "block" : "none";
  if (tab==="users")  loadUsersUI();
  if (tab==="devices") fetchDevices();
}
document.getElementById('navLive').onclick    = ()=>setTab("live");
document.getElementById('navHistory').onclick = ()=>setTab("history");
document.getElementById('navUsers').onclick   = ()=>setTab("users");
document.getElementById('navDevices').onclick = ()=>setTab("devices");

// ----- Live controls
const tabLogin   = document.getElementById('tabLogin');
const tabLogout  = document.getElementById('tabLogout');
const liveLogin  = document.getElementById('liveLogin');
const liveLogout = document.getElementById('liveLogout');
tabLogin.onclick  = ()=>{ tabLogin.classList.remove('ghost'); tabLogout.classList.add('ghost');  liveLogin.style.display='grid'; liveLogout.style.display='none'; };
tabLogout.onclick = ()=>{ tabLogout.classList.remove('ghost'); tabLogin.classList.add('ghost'); liveLogin.style.display='none';  liveLogout.style.display='grid'; };

// ----- Fetch attendance + SSE (fixed order)
async function fetchData(){
  try{
    // Fetch attendance and ensure users are ready before first render
    const [res] = await Promise.all([
      fetch(`${API_URL}?t=${Date.now()}`, { cache:'no-store' }),
      refreshUsers()
    ]);
    const data = await res.json();
    cache = Array.isArray(data) ? data : (data.events || []);
    await ensureHistoryList();
    renderLive();
  }catch(e){ console.warn(e); }
}

function connectSSE(){
  try{
    const es = new EventSource(API_SSE);
    es.onmessage = (evt)=>{
      try{
        const ev = JSON.parse(evt.data);
        cache.push(ev);                  // update events
        renderLive();                    // keep live fresh
        const active = document.querySelector('#nameList .item.active');
        if(active && (ev.name||'') === active.getAttribute('data-name')){
          renderHistoryFor(ev.name);
        }
      }catch(e){ console.warn('SSE parse', e); }
    };
    es.onerror = ()=>{ setTimeout(connectSSE, 3000); es.close(); };
  }catch(e){ console.warn('SSE not supported?', e); }
}

// ----- Users fetch (cache-busted)
async function refreshUsers(){
  try{
    const res = await fetch(`${API_USERS}?t=${Date.now()}`, { cache:'no-store' });
    const data = await res.json();
    users = data.users || [];
    // track version for auto-sync
    lastUsersVersion = Number(data.version || 0) || lastUsersVersion;
  }catch{ users = []; }
}

// poll users/version to auto-sync if changed elsewhere
async function pollUsersVersion(){
  try{
    const r = await fetch(`/users/version?t=${Date.now()}`, { cache:'no-store' });
    const v = (await r.json()).version || 0;
    if (v !== lastUsersVersion){
      lastUsersVersion = v;
      await loadUsersUI();
      await ensureHistoryList();
      renderLive();
    }
  }catch{}
}
setInterval(pollUsersVersion, 4000);

// ----- Live rendering (defensive if users not ready)
function latestByName(){
  const latest = new Map();
  for (const ev of cache){
    const key = ev.name || ev.uid;
    const t = new Date(ev.serverTime || ev.time || 0).getTime();
    const old = latest.get(key);
    if (!old || t > old._t) latest.set(key, Object.assign({_t:t}, ev));
  }
  return Array.from(latest.values()).sort((a,b)=>b._t-a._t);
}
function usersNameSet(){
  return new Set((users || []).map(u => u.name));
}
function avatarImg(name){
  const u = users.find(x => x.name === name);
  return u && u.avatarUrl ? `<img src="${u.avatarUrl}" alt="${name}">` : "";
}
function initials(name){
  const p = String(name||"").trim().split(/\s+/);
  return ((p[0]&&p[0][0])||'').concat((p[1]&&p[1][0])||'').toUpperCase();
}
function renderLive(){
  const latest = latestByName();
  const names  = usersNameSet();
  const filteredLive = (users && users.length) ? latest.filter(e => names.has(e.name)) : latest; // defensive
  const ins  = filteredLive.filter(e => e.action === 'login');
  const outs = filteredLive.filter(e => e.action === 'logout');
  renderPeople(liveLogin, ins);
  renderPeople(liveLogout, outs);
}
function renderPeople(container, list){
  if (list.length === 0){ container.innerHTML = '<div class="muted">No entries</div>'; return; }
  container.innerHTML = list.map(ev=>{
    const when  = new Date(ev.serverTime || ev.time || Date.now()).toLocaleString();
    const badge = ev.action==='login' ? 'login' : 'logout';
    const av    = avatarImg(ev.name);
    return `<div class="person">
      <div class="avatar">${av || initials(ev.name)}</div>
      <div style="flex:1">
        <div class="name">${escapeHtml(ev.name || '')}</div>
        <div class="muted">${escapeHtml(ev.uid || '')} • ${escapeHtml(when)}</div>
      </div>
      <span class="badge ${badge}">${ev.action}</span>
    </div>`;
  }).join('');
}

// ----- History
const exportBtn = document.getElementById('exportBtn');
exportBtn.onclick = ()=>{
  const q = selectedName ? `?name=${encodeURIComponent(selectedName)}` : "";
  window.open(`/attendance/export${q}`, "_blank");
};

async function ensureHistoryList(){
  const listEl = document.getElementById('nameList');
  await refreshUsers();
  listEl.innerHTML = users.map(u=>`<div class="item" data-name="${escapeHtml(u.name)}">${userRow(u)}</div>`).join('');
  listEl.onclick = (e)=>{
    const it = e.target.closest('.item'); if(!it) return;
    listEl.querySelectorAll('.item').forEach(x=>x.classList.remove('active'));
    it.classList.add('active');
    selectedName = it.getAttribute('data-name');
    renderHistoryFor(selectedName);
  };
  // auto-select first if nothing selected
  const first = listEl.querySelector('.item');
  if (first && !listEl.querySelector('.item.active')){
    first.classList.add('active');
    selectedName = first.getAttribute('data-name');
    renderHistoryFor(selectedName);
  }
}
function userRow(u){
  const img = u.avatarUrl
    ? `<div class="avatar" style="width:28px;height:28px;border-radius:8px"><img src="${u.avatarUrl}"></div>`
    : `<div class="avatar" style="width:28px;height:28px;border-radius:8px">${initials(u.name)}</div>`;
  return `<div style="display:flex;align-items:center;gap:8px">${img}<div>${escapeHtml(u.name)}</div></div>`;
}
function renderHistoryFor(name){
  const rows  = document.getElementById('histRows');
  const cards = document.getElementById('histCards');
  const title = document.getElementById('histTitle');
  const count = document.getElementById('selCount');
  const list = cache
    .filter(ev => (ev.name || '') === name)
    .sort((a,b)=> new Date(b.serverTime||b.time||0) - new Date(a.serverTime||a.time||0));
  title.textContent = name || 'Select a person';
  count.style.display = 'inline-flex';
  count.textContent = list.length + ' events';
  rows.innerHTML = list.map(ev=>{
    const when  = new Date(ev.serverTime||ev.time||Date.now()).toLocaleString();
    const badge = ev.action==='login' ? 'login' : 'logout';
    return `<tr><td><span class="badge ${badge}">${ev.action}</span></td><td>${escapeHtml(when)}</td><td>${escapeHtml(ev.uid||'')}</td><td>${escapeHtml(ev.deviceId||'')}</td></tr>`;
  }).join('');
  cards.innerHTML = list.map(ev=>{
    const when  = new Date(ev.serverTime||ev.time||Date.now()).toLocaleString();
    const badge = ev.action==='login' ? 'login' : 'logout';
    return `<div class="hist-card">
      <div class="hist-row"><div class="hist-title">${escapeHtml(ev.action.toUpperCase())}</div><span class="badge ${badge}">${ev.action}</span></div>
      <div class="hist-sub">${escapeHtml(when)}</div>
      <div class="hist-sub">UID: ${escapeHtml(ev.uid||'')}</div>
      <div class="hist-sub">Device: ${escapeHtml(ev.deviceId||'')}</div>
    </div>`;
  }).join('');
}

// ----- Users UI
const addOpen   = document.getElementById('addOpen');
const addPanel  = document.getElementById('addPanel');
const addBtn    = document.getElementById('addBtn');
const addCancel = document.getElementById('addCancel');
const newName   = document.getElementById('newName');
const newUID    = document.getElementById('newUID');
const formMsg   = document.getElementById('formMsg');
const usersGrid = document.getElementById('usersGrid');
const userSearch= document.getElementById('userSearch');
const userSort  = document.getElementById('userSort');
const userCount = document.getElementById('userCount');

addOpen.onclick   = ()=>{ addPanel.style.display = addPanel.style.display==='none' ? 'block' : 'none'; };
addCancel.onclick = ()=>{ addPanel.style.display='none'; newName.value=''; newUID.value=''; formMsg.textContent=''; };

function applyFilterSort(){
  const q = userSearch.value.trim().toLowerCase();
  filtered = users.filter(u => (u.name||'').toLowerCase().includes(q) || (u.uid||'').toLowerCase().includes(q));
  const [field,dir] = userSort.value.split("-");
  filtered.sort((a,b)=>{
    const A = (field==='name' ? a.name : a.uid) || '';
    const B = (field==='name' ? b.name : b.uid) || '';
    return dir === 'asc' ? A.localeCompare(B) : B.localeCompare(A);
  });
  userCount.textContent = `${filtered.length} users`;
  renderUserGrid();
}

function renderUserGrid(){
  usersGrid.innerHTML = filtered.map(u=>{
    const av = u.avatarUrl ? `<img src="${u.avatarUrl}" alt="${u.name}">` : initials(u.name);
    return `<div class="ucard">
      <div class="ucard-head">
        <label class="uavatar" title="Upload photo">
          <input type="file" accept="image/*" style="display:none" onchange="uploadAvatar('${escapeAttr(u.uid)}', this.files[0])">
          ${av}
        </label>
        <div style="min-width:0">
          <div class="uname">${escapeHtml(u.name)}</div>
          <div class="uuid">${escapeHtml(u.uid)}</div>
        </div>
      </div>
      <div class="uactions">
        <button class="btn" onclick="renameUser('${escapeAttr(u.uid)}','${escapeAttr(u.name)}')">Rename</button>
        <button class="btn danger" onclick="deleteUser('${escapeAttr(u.uid)}')">Delete</button>
      </div>
    </div>`;
  }).join('');
}

async function loadUsersUI(){
  await refreshUsers();
  if (!userSort.value) userSort.value = "name-asc";
  // keep current search
  userSearch.value = userSearch.value || "";
  applyFilterSort();
}

addBtn.onclick = async ()=>{
  formMsg.textContent = "";
  const name = newName.value.trim();
  const uid  = newUID.value.trim().toUpperCase();
  if (!name || !uid){ formMsg.textContent="Name and UID are required."; return; }
  const rx = /^([0-9A-F]{2}:){3,9}[0-9A-F]{2}$/;
  if (!rx.test(uid)){ formMsg.textContent="UID must be AA:BB:CC:DD (4–10 bytes)"; return; }
  try{
    const res  = await fetch(API_USERS, { method:"POST", headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ name, uid })});
    const data = await res.json();
    if (!res.ok || !data.ok){ formMsg.textContent = data.error || "Failed to add."; return; }
    showToast("User added");
    newName.value=""; newUID.value=""; addPanel.style.display='none';
    await loadUsersUI();        // refresh users grid
    await ensureHistoryList();  // rebuild history names
    renderLive();               // refresh live with new users set
  }catch{ formMsg.textContent="Network error."; }
};

userSearch.addEventListener('input', applyFilterSort);
userSort.addEventListener('change', applyFilterSort);

// Expose handlers
window.renameUser = async (uid, currentName)=>{
  const name = prompt("New name:", currentName||"");
  if (!name) return;
  try{
    const res  = await fetch(`${API_USERS}/${encodeURIComponent(uid)}`, { method:"PUT", headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ name })});
    const data = await res.json();
    if (!res.ok || !data.ok){ showToast(data.error || "Rename failed"); return; }
    showToast("User renamed");
    await loadUsersUI();
    await ensureHistoryList();
    renderLive();
  }catch{ showToast("Network error"); }
};
window.deleteUser = async (uid)=>{
  if (!confirm("Delete this user and their history?")) return;
  try{
    const res  = await fetch(`${API_USERS}/${encodeURIComponent(uid)}?cascade=true`, { method:"DELETE" });
    const data = await res.json();
    if (!res.ok || !data.ok){ showToast(data.error || "Delete failed"); return; }
    showToast("User deleted");
    await loadUsersUI();
    await ensureHistoryList();
    await fetchData();    // pulls trimmed events (server already deletes by UID)
    renderLive();
  }catch{ showToast("Network error"); }
};
window.uploadAvatar = async (uid, file)=>{
  if (!file) return;
  const fd = new FormData(); fd.append("avatar", file);
  try{
    const res  = await fetch(`/users/${encodeURIComponent(uid)}/avatar`, { method:"POST", body: fd });
    const data = await res.json();
    if (!res.ok || !data.ok){ showToast(data.error || "Upload failed"); return; }
    showToast("Photo updated");
    await loadUsersUI();
    await ensureHistoryList();
    renderLive();
  }catch{ showToast("Network error"); }
};

// ----- Devices
async function fetchDevices(){
  try{
    const res = await fetch(`${API_DEV}?t=${Date.now()}`, { cache:'no-store' });
    const data = await res.json();
    document.getElementById('devicesGrid').innerHTML = (data.devices||[]).map(d=>{
      const last = new Date(d.lastSeen).toLocaleTimeString();
      return `<div class="device">
        <div style="display:flex;align-items:center;justify-content:space-between">
          <div style="font-weight:800">${escapeHtml(d.id)}</div>
          <div class="status-dot ${d.online ? 'online' : 'offline'}"></div>
        </div>
        <div class="muted" style="margin-top:6px">Last seen: ${escapeHtml(last)}</div>
        <div class="muted">RSSI: ${d.rssi ?? '—'}</div>
        <div class="muted">Status: ${d.online ? 'Online' : 'Offline'}</div>
      </div>`;
    }).join('');
  }catch{}
}
setInterval(()=>{ if (getComputedStyle(devicesSection).display!=="none") fetchDevices(); }, 5000);

// ----- Helpers
function escapeHtml(str){ const m={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}; return String(str).replace(/[&<>"']/g,ch=>m[ch]); }
function escapeAttr(str){ return String(str).replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function showToast(msg){ const t=document.getElementById('toast'); t.textContent=msg; t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),1600); }

// ----- Init (await users before first render)
(async () => {
  try{
    const r = await fetch(`/users/version?t=${Date.now()}`, { cache:'no-store' });
    lastUsersVersion = (await r.json()).version || 0;
  }catch{}
  setTab("live");
  await refreshUsers();        // ensure users are ready
  await ensureHistoryList();   // build the sidebar
  await fetchData();           // pull events + render
  connectSSE();
  setInterval(fetchData, 60000); // fallback refresh
})();
