// SpacioDual — Patria's panel. Data lives in Supabase; row-level security only lets staff read it.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { chart } from "./astro.js?v=4";

// Read what the email link put in the address before the Supabase client clears it.
const HASH = new URLSearchParams(location.hash.slice(1));
let recovering = HASH.get("type") === "recovery";

const SUPABASE_URL = "https://umjfqwvbcbixkhiyfdhi.supabase.co";
const SUPABASE_KEY = "sb_publishable_g277_rVVhKEj0mEt-CL3Xg__-qML9Wa"; // public by design; RLS protects the data
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const show = (id, on) => { $(id).hidden = !on; };

// Everything on screen is Puerto Rico time, whatever clock this device uses (no daylight saving there: always UTC-4).
const TZ = "America/Puerto_Rico", PR = "-04:00";
let day = startOfDay(new Date()); // midnight in Puerto Rico
let bookings = [];        // today's bookings (with caller)
let nextBooking = null;   // next upcoming call (any day, 14 days ahead)
let selected = null;      // booking shown in the caller card
let tasks = [];
let pinned = false;       // person opened by hand (search, clients, agenda): keep it on screen across refreshes
let stopMic = () => {};
const drafts = new Map(); // unsaved note per booking, so a note never ends up on another person

// The only way to change who is on screen.
function choose(bk, pin) {
  if (selected?.id !== bk?.id) {
    stopMic();
    if (selected) drafts.set(selected.id, $("note").value);
    $("note").value = (bk && drafts.get(bk.id)) || "";
    $("note-msg").textContent = "";
    openQuest = null; editingSocial = null;
  }
  selected = bk; pinned = pin;
}
// Something half written: don't move to the next call yet.
const busy = () => !!$("note").value.trim() || $("mic-btn").classList.contains("on") || !!openQuest || !!editingSocial;
const overMs = (b) => Date.now() - new Date(b.end_at).getTime();
// The call to show: the one going on or the next one. Finished calls leave as soon as we know they ended,
// or 30 minutes after their time if a call runs long.
function pickNext(rows) {
  const open = rows.filter((b) => b.held !== false && !b.call_ended_at && !(b.held && overMs(b) > 0));
  const [a, b] = open;
  return (a && b && overMs(a) > 0 && new Date(b.start_at) - Date.now() < 5 * 60000 ? b : a) || null;
}

// ---------- helpers ----------
function startOfDay(d) { return new Date(`${ymd(d)}T00:00:00${PR}`); }
function addDays(d, n) { return new Date(d.getTime() + n * 864e5); }
function ymd(d) { return new Date(d.getTime() - 4 * 36e5).toISOString().slice(0, 10); }
const fmtTime = (d) => d.toLocaleTimeString("es", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true });
const fmtDay = (d) => d.toLocaleDateString("es", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

function age(dob) {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = ymd(new Date()).split("-").map(Number);
  let a = ty - y;
  if (tm < m || (tm === m && td < d)) a--;
  return a;
}
function socialHref(v, base) {
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return v;
  if (/\s/.test(v)) return null; // a name, not a handle: shown as text instead
  return base + encodeURIComponent(v.replace(/^@/, ""));
}
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const k of kids) e.append(k);
  return e;
}

// ---------- auth ----------
const only = (id) => ["login", "mfa", "recover", "pending", "offline", "app"].forEach((s) => show(s, s === id));
async function boot() {
  const { data: { session }, error: se } = await sb.auth.getSession();
  if (!session && se && offline(se)) { only("offline"); return; } // still signed in, just no connection
  if (!session) { mfa = null; only(recovering ? "recover" : "login"); return; }
  if (!(await secondStep())) return; // the code screen is up
  if (recovering) { only("recover"); return; }
  const { data: staff, error } = await sb.from("staff").select("name").eq("user_id", session.user.id).maybeSingle();
  if (error) { only("offline"); return; } // a failed check is not "no access"
  if (!staff) { only("pending"); return; }
  only("app");
  await loadAll();
}

// Second step. The database also refuses client data to any session without the code, so this screen can't be skipped.
let mfa = null, mfaBusy = null; // { factorId, setup }
function secondStep() { return mfaBusy ||= checkStep().finally(() => { mfaBusy = null; }); }
async function checkStep() {
  const { data: level } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (level?.currentLevel === "aal2") { mfa = null; return true; }
  if (mfa) { only("mfa"); return false; } // already on screen: keep the same QR
  const fail = (error) => {
    say("mfa-msg", authMsg(error), true);
    show("mfa-setup", false); show("mfa-ask", false); show("mfa-form", false); show("mfa-lost", false); show("mfa-retry", true); only("mfa");
    return false;
  };
  const { data: f, error } = await sb.auth.mfa.listFactors();
  if (error) return fail(error);
  if (f.totp.length) mfa = { factorId: f.totp[0].id, setup: false };
  else {
    for (const old of f.all.filter((x) => x.status !== "verified")) await sb.auth.mfa.unenroll({ factorId: old.id }); // a setup that was never finished
    const { data: n, error: e2 } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Panel SpacioDual", issuer: "SpacioDual" });
    if (e2) return fail(e2);
    mfa = { factorId: n.id, setup: true };
    $("mfa-qr").src = "data:image/svg+xml," + encodeURIComponent(n.totp.qr_code.replace(/^data:[^,]*,/, "")); $("mfa-open").href = n.totp.uri; $("mfa-key").textContent = n.totp.secret;
  }
  show("mfa-setup", mfa.setup); show("mfa-ask", !mfa.setup); show("mfa-lost", !mfa.setup); show("mfa-form", true); show("mfa-retry", false);
  $("mfa-code").value = ""; say("mfa-msg", ""); only("mfa");
  if (!mfa.setup) $("mfa-code").focus();
  return false;
}
$("mfa-retry").addEventListener("click", () => boot());
$("mfa-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = $("mfa-code").value.replace(/\D/g, "");
  if (code.length !== 6) { say("mfa-msg", "El código tiene 6 números.", true); return; }
  if (!mfa) return;
  const btn = $("mfa-form").querySelector("button"); btn.disabled = true; say("mfa-msg", "Revisando…");
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: mfa.factorId, code });
  btn.disabled = false;
  if (error) { $("mfa-code").value = ""; $("mfa-code").focus(); say("mfa-msg", authMsg(error), true); return; }
  $("mfa-qr").removeAttribute("src"); $("mfa-open").href = "#"; $("mfa-key").textContent = ""; $("mfa-code").value = ""; say("mfa-msg", "");
  mfa = null; boot();
});

$("offline-retry").addEventListener("click", async () => {
  const btn = $("offline-retry"); btn.disabled = true; say("offline-msg", "Conectando…");
  try { await boot(); } finally { btn.disabled = false; say("offline-msg", $("offline").hidden ? "" : "Todavía no conecta. Espera un momento y prueba otra vez."); }
});

// No answer from the server. Each browser words it differently (Safari says "Load failed").
const offline = (error) => error?.name === "AuthRetryableFetchError" || /fetch|network|load failed|connection/i.test(String(error?.message || ""));
// Plain-Spanish messages for what Supabase answers.
function authMsg(error) {
  const code = error?.code || "";
  const m = String(error?.message || "");
  if (code === "email_not_confirmed" || /not confirmed/i.test(m)) return "Todavía no confirmaste tu correo. Abre el correo más reciente que te enviamos (mira también en spam) y toca el enlace. Después entra aquí.";
  if (code === "invalid_credentials" || /invalid login/i.test(m)) return "El correo o la contraseña no coinciden. Si no la recuerdas, toca «¿Olvidaste tu contraseña?».";
  if (/security purposes|after \d+ seconds/i.test(m)) return "Ya te enviamos un correo hace un momento. Espera un minuto y revisa tu bandeja (y spam) antes de pedir otro.";
  if (code === "over_email_send_rate_limit" || /rate limit/i.test(m)) return "Se alcanzó el límite de correos por hora. Prueba de nuevo en una hora (un solo toque). Mientras tanto, si recuerdas tu contraseña, entra con ella.";
  if (code === "weak_password" || /weak|at least/i.test(m)) return "Esa contraseña es muy débil. Usa al menos 8 caracteres, mezclando letras y números.";
  if (code === "mfa_verification_failed" || code === "mfa_challenge_expired") return "Ese código no es correcto o ya cambió. Escribe el que ves ahora en la app. Si sigue fallando, revisa que la hora de tu teléfono esté en automático.";
  if (code === "over_request_rate_limit") return "Demasiados intentos. Espera unos minutos y prueba otra vez.";
  if (code === "same_password") return "Esa es tu contraseña actual. Escribe una distinta.";
  if (offline(error)) return "No pudimos conectar. Revisa tu internet e intenta de nuevo en un momento.";
  return "Algo falló. Intenta de nuevo en un minuto. Si sigue pasando, avísale a Sorofe.";
}
function say(id, text, isErr = false) { $(id).textContent = text; $(id).classList.toggle("err", isErr); }

// Locks buttons while a request runs, so nothing gets sent twice.
const loginBtns = () => [...$("login-form").querySelectorAll("button")];
function lock(on) { loginBtns().forEach((b) => { b.disabled = on; }); }
// Keeps an email button off for a minute after it sends, with a visible countdown.
function cooldown(btn, label, secs = 60) {
  btn.disabled = true;
  const t = setInterval(() => {
    secs--;
    if (secs <= 0) { clearInterval(t); btn.disabled = false; btn.textContent = label; return; }
    btn.textContent = `${label} (${secs}s)`;
  }, 1000);
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  lock(true); say("login-msg", "Entrando…");
  const { error } = await sb.auth.signInWithPassword({ email: $("email").value.trim().toLowerCase(), password: $("password").value });
  lock(false);
  if (error) { say("login-msg", authMsg(error), true); return; }
  say("login-msg", ""); boot();
});

const FORGOT_LABEL = "¿Olvidaste tu contraseña?";
$("forgot-btn").addEventListener("click", async () => {
  const email = $("email").value.trim().toLowerCase();
  if (!email) { say("login-msg", "Escribe tu correo arriba y vuelve a tocar «¿Olvidaste tu contraseña?».", true); $("email").focus(); return; }
  lock(true); say("login-msg", "Enviando…");
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  lock(false);
  if (error) { say("login-msg", authMsg(error), true); return; }
  say("login-msg", "Si ese correo tiene cuenta, te llegó un enlace para crear una contraseña nueva. Ábrelo en este mismo aparato (mira también en spam).");
  cooldown($("forgot-btn"), FORGOT_LABEL);
});

$("recover-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const a = $("new-password").value, b = $("new-password2").value;
  if (a.length < 8) { say("recover-msg", "Usa al menos 8 caracteres.", true); return; }
  if (a !== b) { say("recover-msg", "Las dos contraseñas no son iguales.", true); return; }
  const btn = $("recover-form").querySelector("button"); btn.disabled = true; say("recover-msg", "Guardando…");
  const { error } = await sb.auth.updateUser({ password: a });
  btn.disabled = false;
  if (error) { say("recover-msg", /session|jwt|auth/i.test(String(error.message)) && !error.code ? "Ese enlace ya no sirve. Vuelve a pedir uno con «¿Olvidaste tu contraseña?»." : authMsg(error), true); return; }
  recovering = false; history.replaceState(null, "", location.pathname);
  say("recover-msg", ""); boot();
});

// An email link that failed (used already, or replaced by a newer one) comes back with an error in the address.
if (HASH.get("error_code") || HASH.get("error")) {
  recovering = false;
  const code = HASH.get("error_code");
  say("login-msg", code === "otp_expired"
    ? "Ese enlace ya no sirve: caducó, ya se usó, o pediste uno más nuevo. Entra con tu contraseña, o pide un enlace nuevo con «¿Olvidaste tu contraseña?» y abre el correo más reciente."
    : "El enlace del correo no funcionó. Intenta entrar con tu contraseña, o pide uno nuevo.", true);
  history.replaceState(null, "", location.pathname);
}
document.querySelectorAll("[data-logout]").forEach((b) => b.addEventListener("click", async () => { await sb.auth.signOut(); boot(); }));

// ---------- data ----------
let todayKey = ymd(day), rolledFor = "";
async function loadAll() {
  const now = ymd(new Date());
  if (now !== todayKey) { if (ymd(day) === todayKey) day = startOfDay(new Date()); todayKey = now; } // panel left open overnight
  if (rolledFor !== now) { // unfinished tasks from earlier days move to today
    const { error } = await sb.rpc("roll_tasks", { p_today: now });
    if (!error) rolledFor = now;
  }
  $("today-label").textContent = cap(fmtDay(day));
  const from = day.toISOString(), to = addDays(day, 1).toISOString();
  const [b, n, t] = await Promise.all([
    sb.from("bookings").select("*, caller:callers(*)").gte("start_at", from).lt("start_at", to).neq("status", "rescheduled").order("start_at"),
    sb.from("bookings").select("*, caller:callers(*)").eq("status", "accepted").gt("end_at", new Date(Date.now() - 30 * 60000).toISOString())
      .lt("start_at", addDays(new Date(), 14).toISOString()).order("start_at").limit(20),
    sb.from("day_tasks").select("*").eq("day", ymd(day)).order("created_at"),
  ]);
  bookings = b.data || [];
  if (n.error && b.error) return; // no connection: keep what is on screen
  nextBooking = pickNext(n.data || []);
  tasks = t.data || [];
  const fresh = selected && [...(n.data || []), ...bookings].find((x) => x.id === selected.id);
  if (fresh) selected = fresh;
  if (pinned && selected?.id === nextBooking?.id) pinned = false;
  if (!pinned && selected?.id !== nextBooking?.id && !(selected && busy())) choose(nextBooking, false);
  renderAgenda(); renderCaller(); renderTasks(); renderDayScore(); tick();
  loadClients();
  loadApps();
}

// ---------- questionnaires ----------
let appsOpened = false;
const APP_COLS = "id,created_at,name,email,change_wanted,since_when,tried,explore,modality,extra,whatsapp,location,areas,goal,blocker,service,prior_process,what_worked,availability,readiness,status,decided_at";
async function loadApps() {
  const [n, o] = await Promise.all([
    sb.from("applications").select(APP_COLS).eq("status", "new").order("created_at"),
    sb.from("applications").select(APP_COLS).neq("status", "new").order("decided_at", { ascending: false }).limit(30),
  ]);
  show("apps", true);
  if (n.error || o.error) { say("apps-msg", "No se pudieron cargar las solicitudes. Recarga la página.", true); return; }
  const fresh = n.data, old = o.data;
  $("apps-count").textContent = fresh.length === 1 ? "1 nueva" : fresh.length ? `${fresh.length} nuevas` : "Ninguna nueva";
  if (fresh.length && !appsOpened) { $("apps").open = true; appsOpened = true; }
  $("apps-new").replaceChildren(...fresh.map(appItem));
  $("apps-old").replaceChildren(...old.map(appItem));
  show("apps-old-wrap", old.length > 0);
}
// Every answer of one questionnaire, old form or new; empty ones are left out.
function answers(a) {
  const out = [];
  const row = (k, v) => { if (v) out.push(el("div", {}, el("p", { class: "lbl" }, k), el("p", { class: "ans" }, v))); };
  row("WhatsApp", a.whatsapp);
  row("País y ciudad", a.location);
  row("Qué le trae a Spacio Dual", a.change_wanted);
  row("Áreas donde necesita un cambio", (a.areas || []).join(", "));
  row("Hace cuánto", a.since_when);
  row("Qué habría cambiado en tres meses", a.goal);
  row("Qué ha intentado", a.tried);
  row("Qué le ha detenido", a.blocker);
  row("Qué le gustaría explorar", (a.explore || []).join(", "));
  row("Modalidad que le interesa", a.modality);
  row("Servicio que le interesa", a.service);
  row("Proceso previo de coaching, terapia o acompañamiento", a.prior_process);
  row("Qué le funcionó", a.what_worked);
  row("Días y horarios cómodos", a.availability);
  row("Qué tan preparado/a se siente", a.readiness && `${a.readiness} de 10`);
  row("Algo más", a.extra);
  return out;
}
function appItem(a) {
  const li = el("li", { class: "app-item" },
    el("div", {}, el("p", { class: "who" }, a.name), el("a", { href: "mailto:" + a.email, class: "small wrap-any" }, a.email),
      el("span", { class: "muted small" }, ` · ${cap(fmtDay(new Date(a.created_at)))}`)));
  li.append(...answers(a));
  if (a.status !== "new") li.append(el("span", { class: "chip", style: "align-self:flex-start" }, a.status === "approved" ? "Aprobada · enlace enviado" : "No por ahora"));
  if (a.status !== "approved") {
    const btns = el("div", { class: "row" }, el("button", { class: "btn", type: "button", onclick: () => decide(a, "approve", btns) }, "Aprobar y enviar enlace"));
    if (a.status === "new") btns.append(el("button", { class: "btn ghost", type: "button", onclick: () => decide(a, "decline", btns) }, "No por ahora"));
    li.append(btns);
  }
  return li;
}
async function decide(a, decision, btns) {
  btns.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  say("apps-msg", decision === "approve" ? "Enviando el enlace…" : "Guardando…");
  const { error } = await sb.functions.invoke("solicitud-decidir", { body: { id: a.id, decision } });
  const code = error?.context?.status;
  if (!error) say("apps-msg", decision === "approve" ? `Listo. ${a.name} recibirá el enlace en ${a.email}.` : `Guardado. No se envió nada a ${a.name}.`);
  else if (code === 409) say("apps-msg", "Esa solicitud ya estaba decidida.");
  else if (code === 502) say("apps-msg", "El correo no salió, así que la solicitud no quedó aprobada. Intenta otra vez en un minuto.", true);
  else say("apps-msg", "Algo falló. Intenta otra vez.", true);
  await loadApps();
}

// The same answers on the person's page, matched by email (the database ignores dots and +tags the same way).
function emailKey(email) {
  const [user, host] = String(email || "").trim().toLowerCase().split("@");
  if (!user || !host) return null;
  const name = user.split("+")[0];
  return host === "gmail.com" || host === "googlemail.com" ? name.replaceAll(".", "") + "@gmail.com" : name + "@" + host;
}
let shownForm = null; // what is on screen, so the minute refresh doesn't close what is open
async function loadForm() {
  const box = $("f-form"), key = emailKey(selected?.caller?.email);
  const line = (t) => box.replaceChildren(el("p", { class: "muted small" }, t));
  if (shownForm?.key !== key) { shownForm = null; box.replaceChildren(); }
  if (!key) { line("Esta ficha no tiene correo, así que no se puede buscar su cuestionario."); return; }
  const { data, error } = await sb.from("applications").select(APP_COLS).eq("email_key", key).order("created_at", { ascending: false }).limit(5);
  if (emailKey(selected?.caller?.email) !== key) return; // switched person while loading
  if (error) { if (!shownForm) line("No se pudo cargar el cuestionario."); return; }
  const ids = data.map((a) => a.id).join();
  if (shownForm?.ids === ids) return;
  shownForm = { key, ids };
  if (!data.length) { line("No hay un cuestionario con este correo. Puede que lo enviara con otro."); return; }
  box.replaceChildren(...data.map((a, i) => el("details", { class: "tr", ...(i ? {} : { open: "" }) },
    el("summary", {}, "Enviado el " + new Date(a.created_at).toLocaleDateString("es", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" })),
    el("div", { class: "tr-body form-answers" }, ...answers(a)))));
}

// ---------- render ----------
function renderAgenda() {
  const ul = $("agenda"); ul.replaceChildren();
  if (!bookings.length) { ul.append(el("li", { class: "muted small" }, "Sin citas este día.")); return; }
  for (const bk of bookings) {
    const c = bk.caller || {};
    const who = [c.first_name, c.last_name].filter(Boolean).join(" ") || bk.title || c.email || "Sin nombre";
    const li = el("li", { class: (selected && selected.id === bk.id ? "now " : "") + (bk.status === "cancelled" ? "cancelled" : "") });
    li.append(el("button", { type: "button", onclick: () => { choose(bk, bk.id !== nextBooking?.id); renderAgenda(); renderCaller(); } },
      el("span", { class: "t" }, fmtTime(new Date(bk.start_at))),
      dot(bk.caller),
      el("span", { class: "stack" },
        el("span", {}, bk.service ? `${who} · ${bk.service}` : who),
        el("span", { class: "muted small" }, (bk.mode === "presencial" ? "Presencial" : "En línea") + (bk.status === "cancelled" ? " · Cancelada" : "")))));
    ul.append(li);
  }
}

async function renderCaller() {
  show("caller-empty", !selected); show("caller", !!selected); show("session", !!selected);
  renderFocus();
  if (!selected) return;
  const c = selected.caller || {};
  const full = [c.first_name, c.last_name].filter(Boolean).join(" ") || selected.title || c.email || "Sin nombre";
  $("caller-name").textContent = full;
  const s = new Date(selected.start_at), e = new Date(selected.end_at);
  $("caller-when").textContent = `${cap(s.toLocaleDateString("es", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }))} · ${fmtTime(s)} – ${fmtTime(e)}`;
  $("caller-service").textContent = (selected.mode === "presencial" ? "Presencial" : "En línea") + " · " + (selected.service ? "Le interesa: " + selected.service : (selected.reason || "Sin detalle"));
  const cx = $("ip-cancel-booking");
  if (cx) cx.remove();
  if (String(selected.cal_uid || "").startsWith("manual-") && selected.status !== "cancelled") {
    const bk = selected;
    $("caller-service").after(el("button", { type: "button", id: "ip-cancel-booking", class: "cancel-link", onclick: async () => {
      const { error } = await sb.from("bookings").update({ status: "cancelled" }).eq("id", bk.id);
      if (!error) loadAll();
    } }, "Cancelar esta cita presencial"));
  }
  renderPhoto(c);
  show("make-profile", !selected.caller);
  $("photo-input").disabled = !selected.caller;
  $("f-first").textContent = c.first_name || "—";
  $("f-last").textContent = c.last_name || "—";
  $("f-dob").textContent = c.birth_date ? new Date(c.birth_date + "T12:00:00" + PR).toLocaleDateString("es", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" }) : "—";
  const a = age(c.birth_date); $("f-age").textContent = a !== null ? `${a} años` : "—";
  $("f-phone").replaceChildren(c.phone ? el("a", { href: "tel:" + c.phone.replace(/[^\d+]/g, "") }, c.phone) : "—");
  $("f-email").replaceChildren(c.email ? el("a", { href: "mailto:" + c.email }, c.email) : "—");
  $("f-btime").textContent = c.birth_time_unknown ? "No la sabe" : (c.birth_time ? fmtClock(c.birth_time) : "—");
  $("f-bplace").textContent = c.birth_place ? c.birth_place + (c.birth_lat == null ? " (sin confirmar)" : "") : "—";
  renderAstro(c);
  renderQuests();
  loadBriefs();
  $("f-reason").textContent = selected.reason ? `"${selected.reason}"` : "No escribió nada.";
  renderSocial();
  $("f-consent").textContent = selected.caller
    ? `${c.consent_data ? "✓" : "✗"} Datos para preparar la llamada · ${c.consent_transcript ? "✓ Acepta transcripción" : "✗ Sin transcripción"}`
    : "Cita añadida a mano en el panel (sin formulario).";
  await Promise.all([loadNotes(), loadCalls(), loadForm()]);
}

// ---------- who is on screen, and the way back to the next call ----------
function renderFocus() {
  const isNext = !!selected && selected.id === nextBooking?.id;
  show("focus-bar", !!selected && !isNext);
  if (selected && !isNext) {
    $("focus-text").textContent = pinned ? "Ficha abierta por ti." : "Esta llamada terminó. Guarda tu nota y sigue con la próxima.";
    $("focus-back").textContent = nextBooking ? "Ir a la próxima llamada" : "Cerrar ficha";
  }
  const c = selected?.caller, live = isNext && selected.mode === "online" && !!c;
  show("tr-remind", live);
  if (live) {
    $("tr-remind").classList.toggle("no", !c.consent_transcript);
    $("tr-remind").textContent = c.consent_transcript
      ? "✓ Aceptó la transcripción. Entra primero a cal.com con tu cuenta y, al empezar la llamada, toca «Transcribir» (o «Transcribe»)."
      : "✗ No aceptó la transcripción. No la actives en esta llamada.";
  }
}
$("focus-back").addEventListener("click", () => { choose(nextBooking, false); renderAgenda(); renderCaller(); });

// ---------- clients: everyone, with who already had a call ----------
let clients = [], clientsTab = "done", clientsMax = 12, clientsKey = "";
async function loadClients() {
  const { data, error } = await sb.rpc("list_clients");
  if (error) { if (!clients.length) $("clients-list").replaceChildren(el("li", { class: "muted small" }, "No se pudo cargar la lista. Recarga la página.")); return; }
  const key = JSON.stringify(data);
  if (key === clientsKey) return;
  clientsKey = key; clients = data || []; renderClients();
}
const plain = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const digits = (t) => String(t || "").replace(/\D/g, "");
function renderClients() {
  const done = clients.filter((c) => c.completed > 0);
  $("clients-count").textContent = done.length === 1 ? "1 completó llamada" : `${done.length} completaron llamada`;
  document.querySelectorAll("#clients [data-tab]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === clientsTab)));
  const q = $("clients-filter").value.trim(), words = plain(q).split(/\s+/).filter(Boolean), num = digits(q).replace(/^1(\d{10})$/, "$1");
  const rows = (clientsTab === "done" ? done : clients).filter((c) => !q
    || words.every((w) => plain([c.name, c.email, c.phone].join(" ")).includes(w)) || (num.length >= 4 && digits(c.phone).includes(num)));
  const ul = $("clients-list");
  ul.replaceChildren(...rows.slice(0, clientsMax).map((c) => {
    const chips = el("span", { class: "chips" });
    const chip = (t, off) => chips.append(el("span", { class: "chip" + (off ? " off" : "") }, t));
    if (c.completed) {
      if (c.has_transcript) chip("Transcripción ✓");
      else if (!c.transcript_ok) chip("No aceptó transcripción", true);
      else chip(Date.now() - new Date(c.last_call) < 864e5 ? "Transcripción en camino" : "Sin transcripción", true);
      if (c.has_analysis) chip("Análisis ✨");
    }
    if (c.next_call) chip("Próxima: " + new Date(c.next_call).toLocaleDateString("es", { timeZone: TZ, day: "numeric", month: "short" }));
    if (!c.completed && c.missed) chip("No se realizó", true);
    if (!c.completed && !c.missed && !c.next_call) chip("Sin llamadas", true);
    const calls = c.completed ? `${c.completed === 1 ? "1 llamada" : c.completed + " llamadas"} · última ${new Date(c.last_call).toLocaleDateString("es", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" })}` : "Todavía sin llamada completada";
    return el("li", {}, el("button", { type: "button", onclick: () => openCaller(c.caller_id) },
      el("span", { class: "who" }, c.name || c.email || "Sin nombre"),
      el("span", { class: "muted small wrap-any" }, [c.phone, c.email].filter(Boolean).join(" · ") || "Sin contacto"),
      el("span", { class: "small" }, calls), chips));
  }));
  if (!rows.length) ul.append(el("li", { class: "muted small" }, q ? "Nadie coincide con ese filtro." : "Aquí aparecerán las personas cuando termine su llamada."));
  show("clients-more", rows.length > clientsMax);
}
document.querySelectorAll("#clients [data-tab]").forEach((b) => b.addEventListener("click", () => { clientsTab = b.dataset.tab; clientsMax = 12; renderClients(); }));
$("clients-filter").addEventListener("input", () => { clientsMax = 12; renderClients(); });
$("clients-more").addEventListener("click", () => { clientsMax += 24; renderClients(); });

// ---------- this person's calls: status, AI analysis and transcript (its text loads only when opened) ----------
let shownCalls = null; // what is on screen, so the minute refresh doesn't close what is open
async function loadCalls() {
  const box = $("calls"), callerId = selected?.caller_id || null;
  const line = (t) => el("p", { class: "muted small" }, t);
  if (shownCalls?.split("|")[0] !== String(callerId)) { shownCalls = null; box.replaceChildren(); }
  if (!callerId) { box.replaceChildren(line("Todavía no hay llamadas.")); return; }
  const [b, a] = await Promise.all([
    sb.from("bookings").select("id, start_at, end_at, call_started_at, call_ended_at, held, mode, ai_transcript_ok").eq("caller_id", callerId).eq("status", "accepted").order("start_at", { ascending: false }),
    sb.from("call_analyses").select("id, booking_id, content, created_at").eq("caller_id", callerId).is("archived_at", null),
  ]);
  const t = b.error ? b : await sb.from("call_transcripts").select("id, booking_id").in("booking_id", b.data.map((x) => x.id)).is("archived_at", null).order("created_at");
  if ((selected?.caller_id || null) !== callerId) return; // switched person while loading
  if (b.error || a.error || t.error) { if (!shownCalls) box.replaceChildren(line("No se pudieron cargar las llamadas.")); return; }
  const calls = b.data.filter((x) => x.held !== null || x.call_ended_at || overMs(x) > 0);
  const key = [callerId, JSON.stringify([calls, t.data, a.data.map((x) => x.id), !!selected.caller?.consent_transcript])].join("|");
  if (key === shownCalls) return;
  shownCalls = key;
  if (!calls.length) { box.replaceChildren(line("Todavía no hay llamadas anteriores.")); return; }
  box.replaceChildren(...calls.map((c, i) => callItem(c, t.data.filter((x) => x.booking_id === c.id), a.data.find((x) => x.booking_id === c.id), i === 0)));
}
function callItem(c, trs, an, first) {
  const s = new Date(c.call_started_at || c.start_at), consent = !!selected.caller?.consent_transcript;
  const box = el("div", { class: "call" }), msg = el("p", { class: "muted small", role: "status" });
  const setHeld = async (held) => {
    const { error } = await sb.from("bookings").update({ held }).eq("id", c.id);
    if (error) { msg.textContent = "No se guardó. Intenta otra vez."; return; }
    loadCalls(); loadClients();
  };
  box.append(el("div", { class: "row space" },
    el("strong", {}, `${cap(s.toLocaleDateString("es", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" }))} · ${fmtTime(s)}`),
    el("span", { class: "chip" + (c.held ? "" : " off") }, c.held ? (c.mode === "presencial" ? "Cita realizada" : "Realizada") : c.held === false ? "No se realizó" : "Por confirmar")));
  if (an) box.append(analysisBlock(c, an, first, msg));
  else if (trs.length) {
    const run = el("button", { class: "btn small-btn", type: "button", onclick: () => analyse(c.id, box, msg) }, "Analizar la llamada ✨");
    if (consent && c.ai_transcript_ok) box.append(run);
    else if (consent) {
      const ask = el("div", { class: "ask" });
      const start = () => ask.replaceChildren(el("p", { class: "small" }, "Esta persona aceptó la transcripción, pero no que la IA la lea."), el("button", { class: "linkbtn", type: "button", onclick: confirm }, "Me dio su permiso"));
      const confirm = () => ask.replaceChildren(el("p", { class: "small" }, "¿Te dijo que sí a que Claude, una IA, lea la transcripción y te prepare un análisis privado?"),
        el("div", { class: "row" }, el("button", { class: "btn small-btn", type: "button", onclick: async () => {
          const { error } = await sb.from("bookings").update({ ai_transcript_ok: true }).eq("id", c.id);
          if (error) { msg.textContent = "No se guardó. Intenta otra vez."; return; }
          c.ai_transcript_ok = true; ask.remove(); analyse(c.id, box, msg);
        } }, "Sí, me dio permiso"), el("button", { class: "btn ghost small-btn", type: "button", onclick: start }, "Cancelar")));
      start(); box.append(ask);
    }
  }
  for (const [i, t] of trs.entries()) {
    const body = el("div", { class: "tr-body" });
    const d = el("details", { class: "tr" }, el("summary", {}, trs.length > 1 ? `Transcripción, parte ${i + 1}` : "Transcripción"), body);
    d.addEventListener("toggle", () => { if (d.open && !body.childNodes.length) openTranscript(t.id, body); });
    box.append(d);
  }
  if (!trs.length && c.held && c.mode === "online") box.append(el("p", { class: "muted small" }, !consent ? "No aceptó la transcripción."
    : Date.now() - new Date(c.call_ended_at || c.end_at) < 864e5 ? "La transcripción aparecerá aquí cuando Cal.com la envíe." : "No hay transcripción de esta llamada."));
  box.append(msg, el("button", { class: "linkbtn small", type: "button", onclick: () => setHeld(!c.held) }, c.held ? "Marcar como no realizada" : "Marcar como realizada"));
  return box;
}
const copyBtn = (label, text) => { const b = el("button", { class: "btn ghost small-btn", type: "button", onclick: async () => {
  try { await navigator.clipboard.writeText(text()); b.textContent = "Copiado ✓"; } catch { b.textContent = "No se pudo copiar"; }
  setTimeout(() => { b.textContent = label; }, 2000);
} }, label); return b; };
function analysisBlock(c, an, open, msg) {
  const d = el("details", { class: "tr an" }, el("summary", {}, "Análisis de la llamada ✨"),
    el("div", { class: "prep-body" }, ...mdNodes(an.content)),
    el("div", { class: "row an-foot" }, copyBtn("Copiar análisis", () => an.content.replace(/\*\*/g, "")),
      el("button", { class: "linkbtn", type: "button", onclick: () => analyse(c.id, d.closest(".call"), msg) }, "Hacer de nuevo")),
    el("p", { class: "tiny" }, `Hecho por la IA con la transcripción, ${fmtWhen(an.created_at)}. Son sugerencias: puede equivocarse.`));
  d.open = open;
  return d;
}
const analysing = new Set();
async function analyse(id, box, msg) {
  if (analysing.has(id)) return;
  analysing.add(id);
  const btns = [...box.querySelectorAll("button")]; btns.forEach((b) => { b.disabled = true; });
  msg.textContent = "Leyendo la llamada… puede tardar un minuto.";
  let text = "";
  try {
    const { error } = await sb.functions.invoke("call-analysis", { body: { booking_id: id } });
    if (error) { try { text = (await error.context?.json?.())?.message || ""; } catch { /* ignore */ } text ||= "No se pudo analizar ahora. Intenta otra vez."; }
  } finally { analysing.delete(id); btns.forEach((b) => { b.disabled = false; }); }
  msg.textContent = text;
  if (!text) { shownCalls = shownCalls && shownCalls.split("|")[0] + "|"; loadCalls(); loadClients(); }
}
async function openTranscript(id, body) {
  body.replaceChildren(el("p", { class: "muted small" }, "Cargando…"));
  const { data, error } = await sb.from("call_transcripts").select("content").eq("id", id).single();
  if (error || !data) { body.replaceChildren(el("p", { class: "muted small" }, "No se pudo abrir. Cierra y vuelve a intentar.")); setTimeout(() => body.closest("details")?.addEventListener("toggle", () => body.replaceChildren(), { once: true }), 0); return; }
  const turns = parseTranscript(data.content);
  const copy = copyBtn("Copiar texto", () => turns.map((x) => [x.at, x.who ? x.who + ":" : "", x.text].filter(Boolean).join(" ")).join("\n"));
  body.replaceChildren(
    el("div", { class: "tr-text", tabindex: "0", role: "region", "aria-label": "Texto de la transcripción" }, ...turns.map((x) => el("p", {}, el("span", { class: "tr-who" }, [x.who, x.at].filter(Boolean).join(" · ")), x.text))),
    copy,
    el("p", { class: "tiny" }, "Transcripción automática: puede tener errores."));
}
// WebVTT/SRT from Cal Video -> [{who, at, text}], joining lines in a row from the same person. Plain text stays as is.
function parseTranscript(raw) {
  const s = String(raw || "").replace(/\r/g, "");
  if (!s.includes("-->") && !s.startsWith("WEBVTT") && s.trim()) return [{ who: "", at: "", text: s.trim() }];
  const out = [];
  for (const part of s.split(/\n{2,}/)) {
    const lines = part.split("\n"), i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const m = lines[i].match(/(?:(\d+):)?(\d{2}):(\d{2})[.,]\d+\s*-->/);
    let text = lines.slice(i + 1).join(" "), who = "";
    const v = text.match(/^<v>([^<]*?):?<\/v>/) || text.match(/^<v(?:\.[^\s>]*)?\s+([^>]*)>/);
    if (v) { who = v[1].trim(); text = text.slice(v[0].length); }
    text = text.replace(/<\/?(?:v|c|i|b|u|lang|ruby|rt)(?:[.\s][^>]*)?>/g, "").trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.who === who && last.text.length < 600) last.text += " " + text;
    else out.push({ who, at: m ? `${(+m[1] || 0) * 60 + +m[2]}:${m[3]}` : "", text });
  }
  return out.length ? out : [{ who: "", at: "", text: "La transcripción está vacía." }];
}

async function loadNotes() {
  const list = $("notes-list"); list.replaceChildren();
  if (!selected?.caller_id) return;
  const { data: ids } = await sb.from("bookings").select("id").eq("caller_id", selected.caller_id);
  const { data } = await sb.from("session_notes").select("body, created_at").in("booking_id", (ids || []).map((x) => x.id)).order("created_at", { ascending: false });
  if (!data?.length) { list.append(el("li", { class: "muted" }, "Todavía no hay notas.")); return; }
  for (const n of data) list.append(el("li", {}, el("time", {}, new Date(n.created_at).toLocaleString("es", { timeZone: TZ, dateStyle: "medium", timeStyle: "short", hour12: true })), n.body));
}

$("note-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = $("note").value.trim();
  if (!body || !selected) return;
  $("note-msg").textContent = "Guardando…";
  const { error } = await sb.from("session_notes").insert({ booking_id: selected.id, body });
  $("note-msg").textContent = error ? "No se guardó." : "Guardada.";
  if (!error) { $("note").value = ""; loadNotes(); if (!pinned && selected.id !== nextBooking?.id) loadAll(); }
});

const spent = (t) => (t.spent_seconds || 0) + (t.started_at ? Math.max(0, Math.floor((Date.now() - new Date(t.started_at)) / 1000)) : 0);
const mm = (sec) => Math.round(sec / 60);

async function stopTimer(t) {
  if (!t.started_at) return;
  t.spent_seconds = spent(t); t.started_at = null;
  await sb.from("day_tasks").update({ spent_seconds: t.spent_seconds, started_at: null }).eq("id", t.id);
}
async function startTimer(t) {
  for (const o of tasks) if (o !== t && o.started_at) await stopTimer(o); // one timer at a time
  t.started_at = new Date().toISOString();
  await sb.from("day_tasks").update({ started_at: t.started_at }).eq("id", t.id);
}

function renderTasks() {
  const ul = $("tasks"); ul.replaceChildren();
  let done = 0;
  for (const t of tasks) {
    if (t.done) done++;
    const cb = el("input", { type: "checkbox" });
    cb.checked = t.done;
    cb.addEventListener("change", async () => {
      t.done = cb.checked;
      if (!t.done && t.day < todayKey) rolledFor = "";
      if (t.done) await stopTimer(t);
      renderTasks();
      await sb.from("day_tasks").update({ done: t.done }).eq("id", t.id);
    });
    const btn = el("button", { type: "button", class: "timer-btn" + (t.started_at ? " on" : ""), "aria-label": t.started_at ? "Pausar tiempo" : "Empezar tiempo" }, t.started_at ? "❚❚" : "▶");
    btn.addEventListener("click", async () => { if (t.started_at) await stopTimer(t); else await startTimer(t); renderTasks(); });
    if (t.done) btn.disabled = true;
    ul.append(el("li", { class: t.done ? "done" : "" },
      el("label", {}, cb, el("span", {}, t.label, t.first_day && t.first_day < t.day ? el("small", { class: "from" }, "Pendiente desde el " + new Date(t.first_day + "T12:00:00" + PR).toLocaleDateString("es", { timeZone: TZ, day: "numeric", month: "short" })) : ""), el("span", { class: "m", "data-task": t.id }, `${mm(spent(t))} / ${t.minutes} min`)),
      btn));
  }
  $("tasks-count").textContent = `${done} de ${tasks.length}`;
  $("tasks-bar").style.width = tasks.length ? Math.round(done / tasks.length * 100) + "%" : "0";
  renderTaskTotals();
}
function renderTaskTotals() {
  if (!tasks.length) { $("tasks-left").textContent = "Añade lo que tienes que completar hoy."; return; }
  const worked = tasks.reduce((a, t) => a + spent(t) - (t.carried_seconds || 0), 0);
  const left = tasks.filter((t) => !t.done).reduce((a, t) => a + t.minutes, 0);
  $("tasks-left").textContent = `Trabajado hoy: ${mm(worked)} min · Planeado pendiente: ${left} min`;
}
function tickTasks() {
  if (!tasks.some((t) => t.started_at)) return;
  for (const t of tasks) if (t.started_at) {
    const s = document.querySelector(`[data-task="${t.id}"]`);
    if (s) s.textContent = `${mm(spent(t))} / ${t.minutes} min`;
  }
  renderTaskTotals();
}

$("task-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const label = $("task-label").value.trim();
  const minutes = Math.max(0, Math.min(600, parseInt($("task-min").value, 10) || 0));
  if (!label) return;
  const { data, error } = await sb.from("day_tasks").insert({ day: ymd(day), label, minutes }).select().single();
  if (!error) { if (data.day < todayKey) rolledFor = ""; tasks.push(data); $("task-label").value = ""; renderTasks(); }
});

// ---------- in-person appointments (added by hand; Cal.com bookings come in on their own) ----------
function toggleInperson(on) {
  show("inperson-form", on); show("inperson-toggle", !on);
  if (on) { $("ip-msg").textContent = ""; $("ip-name").focus(); }
}
$("inperson-toggle").addEventListener("click", () => toggleInperson(true));
$("ip-cancel").addEventListener("click", () => toggleInperson(false));
$("inperson-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("ip-name").value.trim(), time = $("ip-time").value;
  const mins = Math.max(15, Math.min(480, parseInt($("ip-min").value, 10) || 60));
  if (!name || !time) return;
  const [h, m] = time.split(":").map(Number);
  const start = new Date(day.getTime() + (h * 60 + m) * 60000);
  const end = new Date(start.getTime() + mins * 60000);
  $("ip-msg").textContent = "Guardando…";
  const { data, error } = await sb.from("bookings").insert({
    title: name, reason: $("ip-note").value.trim() || null, start_at: start.toISOString(), end_at: end.toISOString(),
    status: "accepted", mode: "presencial",
  }).select("*, caller:callers(*)").single();
  if (error) { $("ip-msg").textContent = "No se guardó. Intenta de nuevo."; return; }
  $("ip-name").value = ""; $("ip-time").value = ""; $("ip-note").value = "";
  toggleInperson(false); choose(data, true); loadAll();
});

$("prev-day").addEventListener("click", () => { day = addDays(day, -1); loadAll(); });
$("next-day").addEventListener("click", () => { day = addDays(day, 1); loadAll(); });

// ---------- caller profile: missions, photo, astral ----------
const fmtClock = (t) => { return fmtTime(new Date(`2000-01-01T${t.slice(0, 5)}:00${PR}`)); };
const QUESTS = [
  { k: "photo", ic: "📷", t: "Foto", q: "Tómale o sube una foto (con su permiso).", pts: 15, done: (c) => !!c.photo_url, kind: "photo" },
  { k: "last_name", ic: "🪪", t: "Apellidos", q: "«¿Cuáles son tus apellidos?»", pts: 10, kind: "text" },
  { k: "email", ic: "✉️", t: "Correo", q: "«¿A qué correo te envío la confirmación?»", pts: 10, kind: "email" },
  { k: "phone", ic: "📞", t: "Teléfono", q: "«¿A qué número te escribo para recordarte las citas?»", pts: 10, kind: "tel" },
  { k: "birth_date", ic: "🎂", t: "Fecha de nacimiento", q: "«¿Qué día naciste?»", pts: 15, kind: "date" },
  { k: "birth_time", ic: "🕰️", t: "Hora de nacimiento", q: "«¿Sabes a qué hora naciste? Con eso veo tu Luna y tu Ascendente.»", pts: 15, done: (c) => !!c.birth_time || !!c.birth_time_unknown, kind: "time" },
  { k: "birth_place", ic: "📍", t: "Lugar de nacimiento", q: "«¿En qué ciudad naciste?»", pts: 15, done: (c) => c.birth_lat != null, kind: "place" },
  { k: "social", ic: "💬", t: "Redes", q: "«¿Tienes Instagram o Facebook?»", pts: 10, done: (c) => !!(c.instagram || c.facebook), kind: "social" },
];
const isDone = (qd, c) => (qd.done ? qd.done(c) : !!c[qd.k]);
const TOTAL = QUESTS.reduce((a, q) => a + q.pts, 0);
function profile(c) {
  if (!c) return { n: 0, of: QUESTS.length, pts: 0, pct: 0 };
  const won = QUESTS.filter((q) => isDone(q, c));
  const pts = won.reduce((a, q) => a + q.pts, 0);
  return { n: won.length, of: QUESTS.length, pts, pct: Math.round(pts / TOTAL * 100) };
}
function level(pct) {
  if (pct >= 100) return "✨ Perfil completo";
  if (pct >= 70) return "🌸 Flor";
  if (pct >= 40) return "🌿 Brote";
  return "🌱 Semilla";
}
function dot(c) {
  const p = profile(c);
  return el("span", { class: "dot" + (p.pct >= 100 ? " full" : ""), style: `--p:${p.pct}`, title: c ? `Perfil ${p.n}/${p.of}` : "Sin ficha" },
    el("span", {}, c ? (p.pct >= 100 ? "✓" : `${p.n}`) : "—"));
}
function renderDayScore() {
  const people = new Map();
  for (const b of bookings) if (b.status !== "cancelled") people.set(b.caller_id || b.id, b.caller);
  show("day-score-pill", people.size > 0);
  const full = [...people.values()].filter((c) => profile(c).pct >= 100).length;
  $("day-score").textContent = `★ ${full}/${people.size}`;
}

const photoUrls = new Map();
async function renderPhoto(c) {
  const ph = $("photo"), ini = $("photo-initial");
  const src = c.photo_url || "";
  let url = null;
  if (/^https:\/\//.test(src)) url = src;
  else if (src) {
    url = photoUrls.get(src);
    if (!url) {
      const { data } = await sb.storage.from("caller-photos").createSignedUrl(src, 3600);
      url = data?.signedUrl || null;
      if (url) photoUrls.set(src, url);
    }
  }
  if (url) { ph.style.backgroundImage = `url("${encodeURI(url)}")`; ini.textContent = ""; }
  else { ph.style.backgroundImage = ""; ini.textContent = (c.first_name || selected?.title || "?").charAt(0).toUpperCase(); }
}
// Shrink to 512px JPEG in the browser: smaller upload, and it drops the phone's location data.
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 512 / Math.max(img.width, img.height));
      const cv = document.createElement("canvas");
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      cv.toBlob((b) => (b ? res(b) : rej(new Error("photo"))), "image/jpeg", 0.85);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = rej;
    img.src = URL.createObjectURL(file);
  });
}
$("photo-input").addEventListener("change", async (e) => {
  const f = e.target.files?.[0]; e.target.value = "";
  const c = selected?.caller;
  if (!f || !c) return;
  try {
    const blob = await shrink(f);
    const path = `${c.id}/${Date.now()}.jpg`;
    const { error } = await sb.storage.from("caller-photos").upload(path, blob, { contentType: "image/jpeg", upsert: true });
    if (error) throw error;
    await saveCaller({ photo_url: path }, "photo");
  } catch { flash("No se pudo subir la foto. Intenta otra vez."); }
});

function flash(msg) { $("note-msg").textContent = msg; }

async function saveCaller(patch, questKey) {
  const c = selected?.caller;
  if (!c) return false;
  const before = profile(c).pct;
  const { data, error } = await sb.from("callers").update(patch).eq("id", c.id).select().single();
  if (error) { flash(error.code === "23505" ? "Ese correo ya es de otra ficha." : "No se guardó. Intenta otra vez."); return false; }
  for (const b of bookings) if (b.caller_id === c.id) b.caller = Object.assign(b.caller || {}, data);
  if (nextBooking?.caller_id === c.id) nextBooking.caller = Object.assign(nextBooking.caller || {}, data);
  Object.assign(c, data);
  openQuest = null;
  if (editingSocial && questKey === "social") { editingSocial = null; $("f-social").replaceChildren(); }
  await renderCaller(); renderAgenda(); renderDayScore();
  const li = document.querySelector(`[data-quest="${questKey}"]`);
  if (li) { li.classList.remove("won"); void li.offsetWidth; li.classList.add("won"); }
  if (before < 100 && profile(c).pct >= 100) { burst(); if (!briefs.length) makeBrief(true); }
  return true;
}

function burst() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const box = el("div", { class: "burst", "aria-hidden": "true" });
  const colors = ["#417571", "#c49a3a", "#e9c46a", "#8fb8b4", "#d98c6a"];
  for (let i = 0; i < 60; i++) {
    const a = Math.random() * Math.PI * 2, r = 120 + Math.random() * 260;
    box.append(el("i", { style: `left:50%;top:40%;background:${colors[i % 5]};--x:${Math.cos(a) * r}px;--y:${Math.sin(a) * r + 120}px` }));
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 1600);
}

function renderAstro(c) {
  const box = $("f-astro"); box.replaceChildren();
  const ch = chart(c);
  const cell = (k, v, note, off) => el("div", { class: off ? "off" : "" }, el("span", { class: "k" }, k), el("span", { class: "v" }, v), note ? el("span", { class: "n" }, note) : "");
  if (!ch) { box.append(cell("☉ Sol", "—", "Falta la fecha", true), cell("☽ Luna", "—", "Falta la fecha", true), cell("↑ Ascendente", "—", "Falta fecha, hora y lugar", true)); return; }
  box.append(cell("☉ Sol", ch.sun.sign, ch.sun.note));
  box.append(cell("☽ Luna", ch.moon.sign, ch.moon.note || (ch.moon.sure && !(c.birth_time && c.birth_tz) ? "segura para ese día" : "")));
  if (ch.rising) box.append(cell("↑ Ascendente", ch.rising.sign, ch.rising.note));
  else box.append(cell("↑ Ascendente", "—", c.birth_time_unknown ? "Sin hora no se puede" : !c.birth_time ? "Falta la hora" : "Falta confirmar el lugar", true));
}

// ---------- social accounts: always visible, easy to correct ----------
let editingSocial = null; // caller id whose accounts are being corrected
function renderSocial() {
  const c = selected?.caller, soc = $("f-social");
  if (editingSocial && editingSocial !== c?.id) editingSocial = null;
  if (editingSocial && soc.querySelector("form")) return; // the minute refresh must not erase what is being typed
  soc.replaceChildren();
  if (editingSocial) { soc.append(socialForm(c, true)); return; }
  for (const [name, v, base] of [["Instagram", c?.instagram, "https://instagram.com/"], ["Facebook", c?.facebook, "https://facebook.com/"]]) {
    if (!v) continue;
    const href = socialHref(v, base), label = /^https?:/i.test(v) ? name : `${name}: ${v}`;
    soc.append(href ? el("a", { class: "btn ghost wrap-any", href, target: "_blank", rel: "noopener noreferrer" }, label) : el("span", { class: "small wrap-any" }, label));
  }
  const any = !!(c?.instagram || c?.facebook);
  if (!any) soc.append(el("span", { class: "muted small" }, "No compartió redes."));
  if (c) soc.append(el("button", { class: "linkbtn social-edit", type: "button", onclick: () => { editingSocial = c.id; renderSocial(); } }, any ? "Corregir redes" : "Añadir redes"));
}
// Handle, link or name -> what we store. Throws a message for Patria when it can't be right.
function cleanSocial(v, net) {
  const s = v.replace(/[<>"'`]/g, "").trim();
  if (!s) return null;
  const isUrl = /^https?:\/\//i.test(s) || /^(www\.|m\.)?(instagram|facebook|fb)\.com\//i.test(s);
  if (net === "Instagram") {
    const m = s.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([\w.]+)/i);
    if (m) return "@" + m[1];
    const h = s.replace(/^@/, "");
    if (isUrl || !/^[\w.]{1,30}$/.test(h)) throw new Error("Revisa el Instagram: solo letras, números, puntos y guiones bajos.");
    return "@" + h;
  }
  if (isUrl) {
    if (!/^(?:https?:\/\/)?(?:[\w-]+\.)?(facebook|fb)\.com\//i.test(s)) throw new Error("Ese enlace no es de Facebook.");
    return /^https?:/i.test(s) ? s : "https://" + s;
  }
  return /\s/.test(s) ? s : "@" + s.replace(/^@/, "");
}
function socialForm(c, inPlace) {
  const field = (net, value, hint) => el("input", { type: "text", maxlength: "200", placeholder: hint, value: value || "", "aria-label": net, autocapitalize: "none", autocorrect: "off", spellcheck: "false" });
  const ig = field("Instagram", c.instagram, "Instagram (@usuario)"), fb = field("Facebook", c.facebook, "Facebook (nombre o enlace)");
  const msg = el("span", { class: "muted small", role: "status" });
  const btn = el("button", { class: "btn", type: "submit" }, "Guardar");
  const row = el("div", { class: "row" }, btn);
  if (inPlace) row.append(el("button", { class: "btn ghost", type: "button", onclick: () => { editingSocial = null; $("f-social").replaceChildren(); renderSocial(); } }, "Cancelar"));
  const f = el("form", { class: "social-form" }, el("label", { class: "small" }, "Instagram", ig), el("label", { class: "small" }, "Facebook", fb), row, msg);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    let patch;
    try { patch = { instagram: cleanSocial(ig.value, "Instagram"), facebook: cleanSocial(fb.value, "Facebook") }; } catch (err) { msg.textContent = err.message; return; }
    if (!inPlace && !patch.instagram && !patch.facebook) { msg.textContent = "Escribe al menos una."; return; }
    if (selected?.caller?.id !== c.id) return;
    btn.disabled = true; msg.textContent = "Guardando…";
    if (!(await saveCaller(patch, "social"))) { btn.disabled = false; msg.textContent = "No se guardó. Intenta otra vez."; }
  });
  setTimeout(() => ig.focus(), 0);
  return f;
}

let openQuest = null;
function renderQuests() {
  const c = selected?.caller;
  show("quests", !!c);
  if (!c) { $("ring-fg").style.strokeDashoffset = 339.3; $("ring-count").textContent = ""; $("ring-count").closest(".ring-wrap").classList.remove("full"); return; }
  const p = profile(c);
  $("ring-fg").style.strokeDashoffset = (339.3 * (1 - p.pct / 100)).toFixed(1);
  $("ring-count").textContent = `${p.n}/${p.of}`;
  $("ring-count").closest(".ring-wrap").classList.toggle("full", p.pct >= 100);
  $("level").textContent = `${level(p.pct)} · ${p.pts} pts`;
  show("quest-done", p.pct >= 100);
  const ul = $("quest-list"); ul.replaceChildren();
  const ordered = [...QUESTS].sort((a, b) => isDone(a, c) - isDone(b, c));
  const doneChips = el("li", { class: "done-chips" });
  for (const qd of ordered) {
    const done = isDone(qd, c);
    if (done && openQuest !== qd.k) { // finished missions: small chip, tap to edit
      doneChips.append(el("button", { type: "button", class: "chip done-chip", "data-quest": qd.k, title: "Toca para cambiar", onclick: () => {
        if (qd.kind === "photo") { $("photo-input").click(); return; }
        openQuest = qd.k; renderQuests();
      } }, `✓ ${qd.t}`));
      continue;
    }
    const li = el("li", { class: "quest" + (done ? " is-done" : ""), "data-quest": qd.k });
    const head = el("button", { type: "button", "aria-expanded": String(openQuest === qd.k), onclick: () => {
      if (qd.kind === "photo") { $("photo-input").click(); return; }
      openQuest = openQuest === qd.k ? null : qd.k; renderQuests();
    } },
      el("span", { class: "ic" }, done ? "✅" : qd.ic),
      el("span", { class: "stack" }, el("span", {}, qd.t), el("span", { class: "q" }, done ? "Hecho · toca para cambiar" : qd.q)),
      el("span", { class: "pts" }, done ? `+${qd.pts}` : `${qd.pts} pts`));
    li.append(head);
    if (openQuest === qd.k) li.append(questForm(qd, c));
    ul.append(li);
  }
  if (doneChips.childElementCount) ul.append(doneChips);
}

const regionName = new Intl.DisplayNames(["es"], { type: "region" });
function questForm(qd, c) {
  const f = el("form", {});
  const msg = el("span", { class: "muted small", role: "status" });
  const save = (patch) => async (e) => { e?.preventDefault?.(); msg.textContent = "Guardando…"; if (!(await saveCaller(patch(), qd.k))) msg.textContent = ""; };
  const input = (props) => { const i = el("input", props); setTimeout(() => i.focus(), 0); return i; };
  if (qd.kind === "text" || qd.kind === "email" || qd.kind === "tel") {
    const i = input({ type: qd.kind === "text" ? "text" : qd.kind, required: "", maxlength: "120", value: c[qd.k] || "", "aria-label": qd.t });
    f.addEventListener("submit", save(() => ({ [qd.k]: qd.kind === "email" ? i.value.trim().toLowerCase() : i.value.trim() })));
    f.append(el("div", { class: "row" }, i, el("button", { class: "btn", type: "submit" }, "Guardar")));
  } else if (qd.kind === "date") {
    const i = input({ type: "date", required: "", max: ymd(new Date()), min: "1900-01-01", value: c.birth_date || "", "aria-label": qd.t });
    f.addEventListener("submit", save(() => ({ birth_date: i.value })));
    f.append(el("div", { class: "row" }, i, el("button", { class: "btn", type: "submit" }, "Guardar")));
  } else if (qd.kind === "time") {
    const i = input({ type: "time", value: c.birth_time ? c.birth_time.slice(0, 5) : "", "aria-label": qd.t });
    f.addEventListener("submit", (e) => { if (!i.value) { e.preventDefault(); i.focus(); return; } save(() => ({ birth_time: i.value, birth_time_unknown: false }))(e); });
    f.append(el("div", { class: "row" }, i, el("button", { class: "btn", type: "submit" }, "Guardar"),
      el("button", { class: "btn ghost", type: "button", onclick: save(() => ({ birth_time: null, birth_time_unknown: true })) }, "No la sabe")));
  } else if (qd.kind === "place") {
    const i = input({ type: "search", required: "", maxlength: "120", placeholder: "Ciudad, país", value: c.birth_place || "", "aria-label": qd.t });
    const list = el("ul", { class: "places" });
    const search = async (e) => {
      e?.preventDefault?.();
      const q = i.value.trim(); if (q.length < 2) return;
      msg.textContent = "Buscando…"; list.replaceChildren();
      try {
        const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=6&language=es&format=json&name=${encodeURIComponent(q.split(",")[0])}`);
        const j = await r.json();
        const res = j.results || [];
        msg.textContent = res.length ? "Elige el lugar correcto:" : "No lo encontré. Prueba solo con el nombre de la ciudad.";
        for (const p of res) {
          const country = p.country || (p.country_code ? regionName.of(p.country_code) : "");
          const label = [...new Set([p.name, p.admin1, country].filter(Boolean))].join(", ");
          list.append(el("li", {}, el("button", { type: "button", onclick: save(() => ({ birth_place: label, birth_lat: p.latitude, birth_lng: p.longitude, birth_tz: p.timezone })) }, label)));
        }
      } catch { msg.textContent = "No se pudo buscar ahora. Intenta otra vez."; }
    };
    f.addEventListener("submit", search);
    f.append(el("div", { class: "row" }, i, el("button", { class: "btn", type: "submit" }, "Buscar")), list);
    if (c.birth_place && c.birth_lat == null) setTimeout(search, 0);
  } else if (qd.kind === "social") {
    return socialForm(c, false);
  }
  f.append(msg);
  return f;
}

// in-person booking with no profile yet: create one and link it
$("make-profile-btn").addEventListener("click", async () => {
  const bk = selected; if (!bk || bk.caller) return;
  const parts = String(bk.title || "").trim().split(/\s+/);
  const { data: c, error } = await sb.from("callers").insert({ first_name: parts[0] || null, last_name: parts.slice(1).join(" ") || null, consent_data: true }).select().single();
  if (error) { flash("No se pudo crear la ficha."); return; }
  await sb.from("bookings").update({ caller_id: c.id }).eq("id", bk.id);
  bk.caller_id = c.id; bk.caller = c;
  renderCaller(); renderAgenda(); renderDayScore();
});

// ---------- preparation brief (Claude, only what the person shared) ----------
let briefs = [];
// Tiny, safe markdown: builds DOM nodes with textContent only (no innerHTML).
function mdNodes(md) {
  const out = []; let ul = null;
  const inline = (line) => {
    const span = document.createDocumentFragment();
    line.split(/(\*\*[^*]+\*\*)/g).forEach((part) => {
      if (/^\*\*[^*]+\*\*$/.test(part)) span.append(el("strong", {}, part.slice(2, -2)));
      else if (part) span.append(part.replace(/\*/g, ""));
    });
    return span;
  };
  for (const raw of String(md).split("\n")) {
    const line = raw.trim().replace(/^>\s?/, "");
    if (!line) { ul = null; continue; }
    const head = line.match(/^(?:#{1,4}\s*)?\*\*([^*]+)\*\*\s*[—:-]?\s*(.*)$/) || line.match(/^#{1,4}\s+(.*)$/);
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (item) { if (!ul) { ul = el("ul"); out.push(ul); } ul.append(el("li", {}, inline(item[1]))); continue; }
    ul = null;
    if (head) { out.push(el("h4", {}, head[1].trim())); if (head[2]) out.push(el("p", {}, inline(head[2]))); continue; }
    out.push(el("p", {}, inline(line)));
  }
  return out;
}
const fmtWhen = (t) => new Date(t).toLocaleString("es", { timeZone: TZ, dateStyle: "medium", timeStyle: "short", hour12: true });
async function loadBriefs() {
  const c = selected?.caller;
  $("prep-btn").disabled = !c;
  $("prep-msg").textContent = c ? "" : "Crea la ficha primero.";
  briefs = [];
  if (!c) { renderBriefs(); return; }
  const id = c.id;
  const { data } = await sb.from("caller_briefs").select("id, content, created_at, model").eq("caller_id", id).is("archived_at", null).order("created_at", { ascending: false }).limit(10);
  if (selected?.caller?.id !== id) return; // switched caller while loading
  briefs = data || [];
  renderBriefs();
}
function renderBriefs() {
  const body = $("prep-body"); body.replaceChildren();
  const [cur, ...old] = briefs;
  $("prep-btn").textContent = cur ? "Actualizar resumen" : "Preparar resumen";
  if (cur) {
    body.append(...mdNodes(cur.content), el("div", { class: "prep-meta" }, `Hecho ${fmtWhen(cur.created_at)}`,
      el("button", { type: "button", onclick: () => archiveBrief(cur.id) }, "Archivar")));
  } else if (selected?.caller) {
    const p = profile(selected.caller);
    $("prep-msg").textContent = p.pct >= 100 ? "Perfil completo: ya puedes preparar el resumen." : `Se prepara solo cuando el perfil llegue al 100% (va en ${p.pct}%). También puedes pedirlo ahora.`;
  }
  const list = $("prep-list"); list.replaceChildren();
  show("prep-old", old.length > 0);
  for (const b of old) list.append(el("li", {}, el("time", {}, fmtWhen(b.created_at)), ...mdNodes(b.content)));
}
async function archiveBrief(id) {
  const { error } = await sb.from("caller_briefs").update({ archived_at: new Date().toISOString() }).eq("id", id);
  if (!error) loadBriefs();
}
let briefBusy = false;
async function makeBrief(auto = false) {
  const c = selected?.caller;
  if (!c || briefBusy) return;
  if (!c.consent_data) { $("prep-msg").textContent = "Esta persona no dio permiso para usar sus datos."; return; }
  briefBusy = true; $("prep").classList.add("loading"); $("prep-btn").disabled = true;
  $("prep-msg").textContent = auto ? "Perfil completo ✨ Preparando el resumen…" : "Preparando el resumen… (tarda unos segundos)";
  const id = c.id;
  try {
    const { data, error } = await sb.functions.invoke("caller-brief", { body: { caller_id: id } });
    let msg = "";
    if (error) {
      try { msg = (await error.context?.json?.())?.message || ""; } catch { /* ignore */ }
      $("prep-msg").textContent = msg || "No se pudo preparar ahora. Intenta otra vez.";
    } else if (data?.brief && selected?.caller?.id === id) {
      briefs = [data.brief, ...briefs]; renderBriefs(); $("prep-msg").textContent = "Listo.";
    }
  } finally {
    briefBusy = false; $("prep").classList.remove("loading"); $("prep-btn").disabled = !selected?.caller;
  }
}
$("prep-btn").addEventListener("click", () => makeBrief(false));

// ---------- search: people, notes, calls and AI texts ----------
let qTimer = null;
const KINDS = { persona: "Persona", reserva: "En su reserva", nota: "En tus notas", analisis: "En un análisis", transcripcion: "En una transcripción", resumen: "En su resumen" };
async function openCaller(callerId) {
  const { data } = await sb.from("bookings").select("*, caller:callers(*)").eq("caller_id", callerId).order("start_at", { ascending: false });
  const rows = data || [];
  // their next call if it is the one coming up, else the last one that took place, else the latest booking
  const bk = rows.find((b) => b.id === nextBooking?.id) || rows.find((b) => b.held && b.status === "accepted") || rows.find((b) => b.status === "accepted") || rows[0];
  if (!bk) return;
  choose(bk, bk.id !== nextBooking?.id);
  show("q-results", false); $("q").value = "";
  renderAgenda(); renderCaller();
  document.querySelector(".col-caller").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("q").addEventListener("input", () => {
  clearTimeout(qTimer);
  const q = $("q").value.trim();
  if (q.length < 2) { show("q-results", false); return; }
  qTimer = setTimeout(async () => {
    const { data, error } = await sb.rpc("search_clients", { q });
    if ($("q").value.trim() !== q) return;
    const ul = $("q-results"); ul.replaceChildren();
    const seen = new Set();
    for (const r of data || []) {
      const key = r.caller_id + r.kind;
      if (seen.has(key)) continue; seen.add(key);
      ul.append(el("li", {}, el("button", { type: "button", onclick: () => openCaller(r.caller_id) },
        el("span", { class: "k" }, KINDS[r.kind] || "Coincidencia"),
        el("span", {}, r.name || "Sin nombre"),
        r.snippet ? el("span", { class: "s" }, r.snippet) : "")));
    }
    if (!ul.childElementCount) ul.append(el("li", { class: "none" }, error ? "No se pudo buscar." : "Nada encontrado."));
    show("q-results", true);
  }, 300);
});
$("q").addEventListener("keydown", (e) => { if (e.key === "Escape") { show("q-results", false); $("q").blur(); } });
document.addEventListener("click", (e) => { if (!e.target.closest(".search")) show("q-results", false); });

// ---------- voice notes (browser speech-to-text, Spanish) ----------
(() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $("mic-btn");
  if (!SR) return; // browser without dictation: typing still works
  btn.hidden = false;
  let rec = null, on = false, base = "";
  const stop = () => { on = false; btn.classList.remove("on"); btn.textContent = "🎙 Dictar"; rec?.stop(); };
  stopMic = () => { if (on) stop(); };
  btn.addEventListener("click", () => {
    if (on) { stop(); return; }
    rec = new SR(); rec.lang = "es-PR"; rec.continuous = true; rec.interimResults = true;
    const ta = $("note"); base = ta.value ? ta.value.replace(/\s*$/, " ") : "";
    let finals = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finals += t.trim() + " "; else interim += t;
      }
      ta.value = base + finals + interim;
    };
    rec.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { flash("Permite el micrófono para dictar."); stop(); } };
    rec.onend = () => { if (on) { base = $("note").value.replace(/\s*$/, " "); finals = ""; try { rec.start(); } catch { stop(); } } };
    rec.start(); on = true; btn.classList.add("on"); btn.textContent = "■ Parar";
    flash("Escuchando… habla con calma. Puedes corregir antes de guardar.");
  });
  $("note-form").addEventListener("submit", () => { if (on) stop(); }, true);
})();

// ---------- clock + countdown ----------
function tick() {
  const now = new Date();
  $("clock").textContent = fmtTime(now);
  const join = $("join-btn");
  if (!nextBooking) { $("countdown-label").textContent = "Próxima llamada"; $("countdown").textContent = "Ninguna"; join.hidden = true; return; }
  const s = new Date(nextBooking.start_at), e = new Date(nextBooking.end_at);
  const inCall = now >= s && now < e, late = now >= e;
  const target = inCall ? e : s;
  let left = Math.max(0, Math.floor((target - now) / 1000));
  const d = Math.floor(left / 86400); left %= 86400;
  const p = (n) => String(n).padStart(2, "0");
  if (late) { const m = Math.floor((now - e) / 1000); $("countdown-label").textContent = "Pasó de su hora"; $("countdown").textContent = `+${p(Math.floor(m / 60))}:${p(m % 60)}`; }
  else $("countdown-label").textContent = inCall ? "En llamada · termina en" : "Próxima llamada en";
  if (!late) $("countdown").textContent = (d ? `${d}d ` : "") + `${p(Math.floor(left / 3600))}:${p(Math.floor(left / 60) % 60)}:${p(left % 60)}`;
  if (nextBooking.meeting_url) { join.href = nextBooking.meeting_url; join.hidden = false; } else join.hidden = true;
}
setInterval(() => { tick(); tickTasks(); }, 1000);
setInterval(() => { if (!$("app").hidden) loadAll(); }, 60000);
sb.auth.onAuthStateChange((ev) => {
  if (ev === "PASSWORD_RECOVERY") { recovering = true; boot(); }
  else if (ev === "SIGNED_OUT") boot();
});
boot();
