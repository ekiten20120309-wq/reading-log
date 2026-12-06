(() => {
  "use strict";
  const KEY = "readingLogAppV1";
  const LEGACY_KEY = "readingLogPrototypeV1";
  const $ = id => document.getElementById(id);
  const cfg = window.READING_LOG_CONFIG || {};
  const configured = /^https:\/\/.+\.supabase\.co$/.test(cfg.supabaseUrl || "") && !!cfg.supabaseAnonKey && !String(cfg.supabaseAnonKey).includes("YOUR_");
  const db = configured && window.supabase ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  let currentUser = null;
  let authMode = "login";
  let authLoadToken = 0;
  let saveQueue = Promise.resolve();
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  };
  const monthNow = () => today().slice(0,7);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const fmt = n => Number(n || 0).toLocaleString("ja-JP");
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  let state = {version:1, settings:{defaultCpp:600}, books:[], records:[]};
  let toastTimer;

  function normalizeBook(b) {
    return {id:String(b.id || uid()), title:String(b.title || "名称未設定"), author:String(b.author || ""), volume:String(b.volume || ""), totalPages:Number(b.totalPages || 0), cpp:Number(b.cpp || 600), createdAt:b.createdAt || new Date().toISOString()};
  }
  function normalizeRecord(r) {
    const actual = r.actualChars === null || r.actualChars === undefined || r.actualChars === "" ? null : Number(r.actualChars);
    return {id:String(r.id || uid()), bookId:String(r.bookId || ""), date:String(r.date || today()), pages:Number(r.pages || 0), actualChars:Number.isFinite(actual) ? actual : null, createdAt:r.createdAt || new Date().toISOString()};
  }
  async function loadUserData(user) {
    const token = ++authLoadToken;
    currentUser = user;
    state = {version:2, settings:{defaultCpp:600}, books:[], records:[]};
    try {
      const {data, error} = await db.from("reading_log_data").select("payload").eq("user_id", user.id).maybeSingle();
      if (error) throw error;
      if (token !== authLoadToken || currentUser?.id !== user.id) return;
      if (data?.payload) {
        const parsed = data.payload;
        state = {...state, ...parsed, settings:{...state.settings,...parsed.settings}};
        state.books = (state.books || []).map(normalizeBook);
        state.records = (state.records || parsed.logs || []).map(normalizeRecord);
      } else {
        // Offer a one-time migration of data from the old browser-only version.
        const oldRaw = localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY);
        let migratedLocal = false;
        if (oldRaw && confirm("このブラウザに以前のReading Logデータがあります。現在ログイン中のアカウントに引き継ぎますか？")) {
          try {
            const old = JSON.parse(oldRaw);
            state.books = (old.books || []).map(normalizeBook);
            state.records = (old.records || old.logs || []).map(normalizeRecord);
            state.settings.defaultCpp = Number(old.settings?.defaultCpp) || 600;
            migratedLocal = true;
          } catch (e) { console.warn("Legacy migration skipped", e); }
        }
        const saved = await persist();
        if (saved && migratedLocal) { localStorage.removeItem(KEY); localStorage.removeItem(LEGACY_KEY); }
      }
      if (token !== authLoadToken) return;
      document.body.classList.add("authenticated");
      $("auth-screen").classList.add("hidden");
      $("account-email").textContent = user.email || "ログイン中";
      const allYears = new Set([new Date().getFullYear(), ...state.records.map(r=>Number(r.date.slice(0,4)))]);
      $("stats-year").innerHTML=[...allYears].sort((a,b)=>b-a).map(y=>`<option value="${y}">${y}年</option>`).join("");
      renderAll();
    } catch (e) {
      console.error("Cloud data load failed", e);
      $("auth-note").textContent = "データを読み込めませんでした。Supabaseの設定とSQL、ネット接続を確認してください。";
      notify("クラウドデータを読み込めませんでした。");
    }
  }
  async function persist() {
    if (!db || !currentUser) return false;
    const ownerId = currentUser.id;
    const payload = {version:2, settings:state.settings, books:state.books, records:state.records};
    const save = async () => {
      if (currentUser?.id !== ownerId) return false;
      try {
        const {error} = await db.from("reading_log_data").upsert({user_id:ownerId, payload, updated_at:new Date().toISOString()}, {onConflict:"user_id"});
        if (error) throw error;
        return true;
      } catch (e) {
        console.error("Cloud save failed", e);
        notify("クラウドへの保存に失敗しました。通信状態を確認してください。");
        return false;
      }
    };
    saveQueue = saveQueue.then(save, save);
    return saveQueue;
  }
  function notify(message) {
    const el = $("toast"); el.textContent = message; el.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }
  function bookFor(id) { return state.books.find(b => b.id === id); }
  function isActual(r) { return r.actualChars !== null && Number.isFinite(r.actualChars); }
  function estimatedChars(r) { return isActual(r) ? 0 : r.pages * (bookFor(r.bookId)?.cpp || state.settings.defaultCpp); }
  function actualChars(r) { return isActual(r) ? r.actualChars : 0; }
  function recordLabel(r) { const b=bookFor(r.bookId); return `${b?.title || "削除済みの本"} ${b?.volume || ""}`.trim(); }
  function monthRecords(month) { return state.records.filter(r => r.date.startsWith(month)); }
  function sum(records, fn) { return records.reduce((n,r)=>n+fn(r),0); }
  function showTab(tab) {
    document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("active",b.dataset.tab===tab));
    document.querySelectorAll(".view").forEach(v=>v.classList.toggle("active",v.id===`view-${tab}`));
    if(tab==="stats") renderStats();
    if(tab==="books") renderBooks();
    if(tab==="records") renderRecords();
  }
  function renderDashboard() {
    const month=$("dashboard-month").value || monthNow(), records=monthRecords(month);
    $("dash-pages").textContent=fmt(sum(records,r=>r.pages));
    $("dash-estimated").textContent=fmt(sum(records,estimatedChars));
    $("dash-actual").textContent=fmt(sum(records,actualChars));
    $("dash-books").textContent=fmt(new Set(records.map(r=>r.bookId)).size);
    const [y,m]=month.split("-").map(Number),days=new Date(y,m,0).getDate();
    const daily=Array(days).fill(0); records.forEach(r=>{daily[Number(r.date.slice(8,10))-1]+=r.pages;});
    const max=Math.max(1,...daily);
    $("daily-chart-end").textContent=`${days}日`;
    $("daily-chart").innerHTML=daily.map((v,i)=>`<div class="bar ${today()===`${month}-${String(i+1).padStart(2,"0")}`?"today":""}" style="height:${Math.max(v?3:1,v/max*100)}%" title="${i+1}日：${fmt(v)}ページ"></div>`).join("");
    const recent=[...state.records].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5);
    $("recent-records").classList.toggle("empty",!recent.length);
    $("recent-records").innerHTML=recent.length?recent.map(r=>`<div class="compact-item"><span><b>${esc(recordLabel(r))}</b><br><span class="muted">${esc(r.date)}</span></span><b>${fmt(r.pages)} p</b></div>`).join(""):"まだ読書記録がありません。";
    const books=[...state.books].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,5);
    $("recent-books").classList.toggle("empty",!books.length);
    $("recent-books").innerHTML=books.length?books.map(b=>`<div class="compact-item"><span><b>${esc(b.title)}</b><br><span class="muted">${esc(b.author)} ${esc(b.volume)}</span></span><span>${fmt(b.totalPages)} p</span></div>`).join(""):"本を登録してみましょう。";
  }
  function renderBooks() {
    const q=$("book-search").value.trim().toLowerCase(), sort=$("book-sort").value;
    let books=state.books.filter(b=>`${b.title} ${b.author} ${b.volume}`.toLowerCase().includes(q));
    books.sort(sort==="author"?(a,b)=>a.author.localeCompare(b.author,"ja"):sort==="recent"?(a,b)=>b.createdAt.localeCompare(a.createdAt):(a,b)=>a.title.localeCompare(b.title,"ja"));
    $("book-list").innerHTML=books.length?books.map(b=>{
      const logs=state.records.filter(r=>r.bookId===b.id),read=sum(logs,r=>r.pages),pct=b.totalPages?Math.min(100,read/b.totalPages*100):0;
      return `<article class="book-card"><h3>${esc(b.title)} <span class="muted">${esc(b.volume)}</span></h3><div class="book-meta">${esc(b.author||"作者未入力")}<br>総ページ数 ${fmt(b.totalPages)} p ・ 推定 ${fmt(b.cpp)} 文字/p</div><div class="book-progress"><i style="width:${pct}%"></i></div><div class="book-meta">記録済み ${fmt(read)} ページ（登録ページ数との比較・目安）</div><div class="card-actions"><button class="secondary" data-edit-book="${esc(b.id)}">編集</button><button class="secondary" data-delete-book="${esc(b.id)}">削除</button></div></article>`;
    }).join(""):`<div class="panel empty">該当する本がありません。タイトルや作者を変えて検索するか、本を登録してください。</div>`;
  }
  function renderRecords() {
    const q=$("record-search").value.trim().toLowerCase(), month=$("record-month-filter").value;
    let records=[...state.records].filter(r=>(!month||r.date.startsWith(month))&&recordLabel(r).toLowerCase().includes(q));
    records.sort((a,b)=>b.date.localeCompare(a.date)||b.createdAt.localeCompare(a.createdAt));
    $("record-list").innerHTML=records.length?records.map(r=>`<article class="record-row"><div class="record-date">${esc(r.date)}</div><div><div class="record-title">${esc(recordLabel(r))}</div><div class="record-detail">${fmt(r.pages)}ページ ・ ${isActual(r)?`${fmt(r.actualChars)}文字（実測）`:`${fmt(estimatedChars(r))}文字（推定）`}</div></div><div class="record-actions"><button class="secondary" data-edit-record="${esc(r.id)}">編集</button><button class="secondary" data-delete-record="${esc(r.id)}">削除</button></div></article>`).join(""):`<div class="panel empty">条件に合う記録がありません。</div>`;
  }
  function renderStats() {
    const year=Number($("stats-year").value)||new Date().getFullYear(), records=state.records.filter(r=>r.date.startsWith(String(year)));
    $("year-pages").textContent=fmt(sum(records,r=>r.pages));
    $("year-estimated").textContent=fmt(sum(records,estimatedChars));
    $("year-actual").textContent=fmt(sum(records,actualChars));
    const vals=Array(12).fill(0);records.forEach(r=>vals[Number(r.date.slice(5,7))-1]+=r.pages);
    const max=Math.max(1,...vals);
    $("monthly-chart").innerHTML=vals.map((v,i)=>`<div class="bar" style="height:${Math.max(v?3:1,v/max*100)}%" title="${i+1}月：${fmt(v)}ページ"><span>${i+1}</span></div>`).join("");
    const byBook=new Map();records.forEach(r=>byBook.set(r.bookId,(byBook.get(r.bookId)||0)+r.pages));
    const ranked=[...byBook.entries()].sort((a,b)=>b[1]-a[1]).slice(0,10), maxRank=Math.max(1,...ranked.map(x=>x[1]));
    $("ranking-list").innerHTML=ranked.length?ranked.map(([id,p],i)=>`<div class="ranking-row"><span class="rank-num">${i+1}</span><div><b>${esc(bookFor(id)?.title||"削除済みの本")} ${esc(bookFor(id)?.volume||"")}</b><div class="rank-track"><i style="width:${p/maxRank*100}%"></i></div></div><span class="ranking-pages">${fmt(p)} p</span></div>`).join(""):`<p class="muted">この年の読書記録はまだありません。</p>`;
  }
  function refreshBookSelect(selected) {
    $("record-book").innerHTML='<option value="">本を選択してください</option>'+state.books.map(b=>`<option value="${esc(b.id)}">${esc(b.title)} ${esc(b.volume)}</option>`).join("");
    if(selected) $("record-book").value=selected;
  }
  function openBook(book) {
    $("book-form").reset(); $("book-id").value=book?.id||"";
    $("book-dialog-title").textContent=book?"本を編集":"本を登録";
    $("book-title").value=book?.title||""; $("book-author").value=book?.author||"";
    $("book-volume").value=book?.volume||""; $("book-total").value=book?.totalPages||"";
    $("book-cpp").value=book?.cpp||state.settings.defaultCpp;
    $("book-dialog").showModal();
  }
  function openRecord(record) {
    if(!state.books.length){notify("先に本を登録してください。");showTab("books");return;}
    $("record-form").reset(); $("record-id").value=record?.id||"";
    $("record-dialog-title").textContent=record?"読書記録を編集":"読書記録を追加";
    refreshBookSelect(record?.bookId); $("record-date").value=record?.date||today();
    $("record-pages").value=record?.pages||""; $("record-actual").value=record?.actualChars??"";
    $("record-dialog").showModal();
  }
  function exportData() {
    const blob=new Blob([JSON.stringify({...state,exportedAt:new Date().toISOString()},null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob),a=document.createElement("a");
    a.href=url;a.download=`reading-log-backup-${today()}.json`;a.click();URL.revokeObjectURL(url);notify("バックアップを書き出しました。");
  }
  function importData(file) {
    const reader=new FileReader();
    reader.onload=()=>{try{
      const parsed=JSON.parse(reader.result);
      if(!Array.isArray(parsed.books)||!(Array.isArray(parsed.records)||Array.isArray(parsed.logs)))throw new Error("format");
      if(!confirm("現在のデータを読み込んだバックアップの内容に置き換えます。先に現在のデータをバックアップしましたか？"))return;
      state={version:1,settings:{defaultCpp:Number(parsed.settings?.defaultCpp)||600},books:parsed.books.map(normalizeBook),records:(parsed.records||parsed.logs||[]).map(normalizeRecord)};
      persist();renderAll();notify("バックアップを復元しました。");
    }catch(e){notify("読み込めないファイルです。Reading LogのJSONバックアップを選んでください。");}};
    reader.readAsText(file);
  }
  function renderAll(){renderDashboard();renderBooks();renderRecords();renderStats();$("default-cpp").value=state.settings.defaultCpp;}
  document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>showTab(b.dataset.tab)));
  document.querySelectorAll("[data-go]").forEach(b=>b.addEventListener("click",()=>showTab(b.dataset.go)));
  $("dashboard-month").value=monthNow(); $("record-date").value=today(); $("record-month-filter").value="";
  const years=new Set([new Date().getFullYear()]);state.records.forEach(r=>years.add(Number(r.date.slice(0,4))));
  $("stats-year").innerHTML=[...years].sort((a,b)=>b-a).map(y=>`<option value="${y}">${y}年</option>`).join("");
  $("new-book-btn").onclick=()=>openBook();$("new-record-btn").onclick=()=>openRecord();
  $("book-form").addEventListener("submit",e=>{
    e.preventDefault();const id=$("book-id").value;
    const item={id:id||uid(),title:$("book-title").value.trim(),author:$("book-author").value.trim(),volume:$("book-volume").value.trim(),totalPages:Number($("book-total").value),cpp:Number($("book-cpp").value),createdAt:id?(bookFor(id)?.createdAt||new Date().toISOString()):new Date().toISOString()};
    if(!item.title||item.totalPages<1||item.cpp<1)return;
    if(id)state.books=state.books.map(b=>b.id===id?item:b);else state.books.push(item);
    persist();$("book-dialog").close();renderAll();notify(id?"本の情報を更新しました。":"本を登録しました。");
  });
  $("record-form").addEventListener("submit",e=>{
    e.preventDefault();const id=$("record-id").value,actualRaw=$("record-actual").value;
    const item={id:id||uid(),bookId:$("record-book").value,date:$("record-date").value,pages:Number($("record-pages").value),actualChars:actualRaw===""?null:Number(actualRaw),createdAt:id?(state.records.find(r=>r.id===id)?.createdAt||new Date().toISOString()):new Date().toISOString()};
    if(!item.bookId||!item.date||item.pages<1||item.actualChars!==null&&item.actualChars<0)return;
    if(id)state.records=state.records.map(r=>r.id===id?item:r);else state.records.push(item);
    persist();$("record-dialog").close();renderAll();notify(id?"読書記録を更新しました。":"読書記録を保存しました。");
  });
  document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>$(b.dataset.close).close()));
  $("book-list").addEventListener("click",e=>{
    const edit=e.target.closest("[data-edit-book]"),del=e.target.closest("[data-delete-book]");
    if(edit)openBook(bookFor(edit.dataset.editBook));
    if(del){const b=bookFor(del.dataset.deleteBook);if(b&&confirm(`「${b.title}」と、この本に紐づく読書記録を削除しますか？`)){state.books=state.books.filter(x=>x.id!==b.id);state.records=state.records.filter(r=>r.bookId!==b.id);persist();renderAll();notify("本と関連する記録を削除しました。");}}
  });
  $("record-list").addEventListener("click",e=>{
    const edit=e.target.closest("[data-edit-record]"),del=e.target.closest("[data-delete-record]");
    if(edit)openRecord(state.records.find(r=>r.id===edit.dataset.editRecord));
    if(del){const r=state.records.find(x=>x.id===del.dataset.deleteRecord);if(r&&confirm("この読書記録を削除しますか？")){state.records=state.records.filter(x=>x.id!==r.id);persist();renderAll();notify("読書記録を削除しました。");}}
  });
  $("dashboard-month").addEventListener("change",renderDashboard);
  $("book-search").addEventListener("input",renderBooks);$("book-sort").addEventListener("change",renderBooks);
  $("record-search").addEventListener("input",renderRecords);$("record-month-filter").addEventListener("change",renderRecords);
  $("stats-year").addEventListener("change",renderStats);
  $("save-settings").onclick=()=>{const n=Number($("default-cpp").value);if(!Number.isInteger(n)||n<1||n>10000){notify("1〜10,000の範囲で入力してください。");return;}state.settings.defaultCpp=n;persist();notify("設定を保存しました。新しく登録する本に適用されます。");};
  $("export-data").onclick=exportData;
  $("import-file").addEventListener("change",e=>{if(e.target.files[0])importData(e.target.files[0]);e.target.value="";});
  function setAuthMode(mode) {
    authMode = mode;
    $("show-login").className = mode === "login" ? "primary" : "secondary";
    $("show-signup").className = mode === "signup" ? "primary" : "secondary";
    $("auth-submit").textContent = mode === "login" ? "ログイン" : "アカウントを作成";
    $("auth-password").autocomplete = mode === "login" ? "current-password" : "new-password";
    $("auth-note").textContent = mode === "login" ? "登録済みのメールアドレスでログインしてください。" : "メールアドレスと8文字以上のパスワードを登録してください。";
  }
  $("show-login").onclick = () => setAuthMode("login");
  $("show-signup").onclick = () => setAuthMode("signup");
  $("auth-form").addEventListener("submit", async e => {
    e.preventDefault();
    if (!db) { $("auth-note").textContent = "まだ接続設定が完了していません。config.jsにSupabase URLと公開用キーを設定してください。"; return; }
    const email = $("auth-email").value.trim(), password = $("auth-password").value;
    $("auth-submit").disabled = true;
    $("auth-note").textContent = "処理しています…";
    try {
      const result = authMode === "login"
        ? await db.auth.signInWithPassword({email, password})
        : await db.auth.signUp({email, password});
      if (result.error) throw result.error;
      if (authMode === "signup" && !result.data.session) {
        $("auth-note").textContent = "登録を受け付けました。確認メールが届いた場合は、メール内のリンクを開いてからログインしてください。";
      } else {
        $("auth-note").textContent = "認証しました。データを準備しています…";
      }
    } catch (err) {
      console.error("Authentication failed", err);
      $("auth-note").textContent = err.message || "認証に失敗しました。入力内容を確認してください。";
    } finally { $("auth-submit").disabled = false; }
  });
  $("logout-btn").onclick = async () => {
    if (!db) return;
    const {error} = await db.auth.signOut();
    if (error) notify("ログアウトできませんでした。");
  };
  if (!db) {
    $("auth-note").textContent = "公開準備中です。Supabaseの接続設定がまだ完了していません（config.js）。";
  } else {
    db.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session?.user) {
        authLoadToken++;
        currentUser = null;
        state = {version:2, settings:{defaultCpp:600}, books:[], records:[]};
        document.body.classList.remove("authenticated");
        $("auth-screen").classList.remove("hidden");
        $("account-email").textContent = "";
        return;
      }
      if (event === "SIGNED_IN" || event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") {
        if (currentUser?.id !== session.user.id || !document.body.classList.contains("authenticated")) {
          setTimeout(() => loadUserData(session.user), 0);
        }
      }
    });
    db.auth.getSession().then(({data, error}) => {
      if (error) throw error;
      if (data.session?.user) loadUserData(data.session.user);
    }).catch(err => { console.error(err); $("auth-note").textContent = "ログイン状態を確認できませんでした。ページを再読み込みしてください。"; });
  }
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  navigator.serviceWorker.getRegistrations().then(registrations => {
    registrations.forEach(registration => registration.unregister());
  });
}
