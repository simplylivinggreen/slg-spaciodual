// SpacioDual — Patria's panel. Data lives in Supabase; row-level security only lets staff read it.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const SUPABASE_URL = "https://umjfqwvbcbixkhiyfdhi.supabase.co";
const SUPABASE_KEY = "sb_publishable_g277_rVVhKEj0mEt-CL3Xg__-qML9Wa"; // public by design; RLS protects the data
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const show = (id, on) => { $(id).hidden = !on; };

let day = startOfDay(new Date());
let bookings = [];        // today's bookings (with caller)
let nextBooking = null;   // next upcoming call (any day, 14 days ahead)
let selected = null;      // booking shown in the caller card
let tasks = [];

// ---------- helpers ----------
function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
const fmtTime = (d) => d.toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" });
const fmtDay = (d) => d.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

function age(dob) {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const t = new Date();
  let a = t.getFullYear() - y;
  if (t.getMonth() + 1 < m || (t.getMonth() + 1 === m && t.getDate() < d)) a--;
  return a;
}
function sign(dob) {
  if (!dob) return null;
  const [, m, d] = dob.split("-").map(Number);
  const md = m * 100 + d;
  const z = [[120, "Capricornio"], [219, "Acuario"], [320, "Piscis"], [420, "Aries"], [521, "Tauro"], [621, "Géminis"],
    [722, "Cáncer"], [823, "Leo"], [923, "Virgo"], [1023, "Libra"], [1122, "Escorpio"], [1221, "Sagitario"], [1231, "Capricornio"]];
  for (const [lim, name] of z) if (md <= lim) return name;
  return "Capricornio";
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
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { show("login", true); show("app", false); show("pending", false); return; }
  const { data: staff } = await sb.from("staff").select("name").eq("user_id", session.user.id).maybeSingle();
  if (!staff) { show("login", false); show("pending", true); show("app", false); return; }
  show("login", false); show("pending", false); show("app", true);
  await loadAll();
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-msg").textContent = "Entrando…";
  const { error } = await sb.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
  $("login-msg").textContent = error ? "No se pudo entrar: revisa el correo y la contraseña." : "";
  if (!error) boot();
});
$("signup-btn").addEventListener("click", async () => {
  const email = $("email").value.trim(), password = $("password").value;
  if (!email || password.length < 8) { $("login-msg").textContent = "Escribe tu correo y una contraseña de al menos 8 caracteres."; return; }
  const { error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.href } });
  $("login-msg").textContent = error ? "No se pudo crear: " + error.message : "Listo. Revisa tu correo para confirmar y luego entra.";
});
document.querySelectorAll("[data-logout]").forEach((b) => b.addEventListener("click", async () => { await sb.auth.signOut(); boot(); }));

// ---------- data ----------
async function loadAll() {
  $("today-label").textContent = cap(fmtDay(day));
  const from = day.toISOString(), to = addDays(day, 1).toISOString();
  const [b, n, t] = await Promise.all([
    sb.from("bookings").select("*, caller:callers(*)").gte("start_at", from).lt("start_at", to).neq("status", "rescheduled").order("start_at"),
    sb.from("bookings").select("*, caller:callers(*)").eq("status", "accepted").gt("end_at", new Date().toISOString())
      .lt("start_at", addDays(new Date(), 14).toISOString()).order("start_at").limit(1),
    sb.from("day_tasks").select("*").eq("day", ymd(day)).order("created_at"),
  ]);
  bookings = b.data || [];
  nextBooking = (n.data || [])[0] || null;
  tasks = t.data || [];
  if (!selected || !bookings.find((x) => x.id === selected.id)) {
    selected = bookings.find((x) => nextBooking && x.id === nextBooking.id) || bookings.find((x) => x.status === "accepted") || nextBooking;
  }
  renderAgenda(); renderCaller(); renderTasks(); tick();
}

// ---------- render ----------
function renderAgenda() {
  const ul = $("agenda"); ul.replaceChildren();
  if (!bookings.length) { ul.append(el("li", { class: "muted small" }, "Sin citas este día.")); return; }
  for (const bk of bookings) {
    const c = bk.caller || {};
    const who = [c.first_name, c.last_name].filter(Boolean).join(" ") || bk.title || c.email || "Sin nombre";
    const li = el("li", { class: (selected && selected.id === bk.id ? "now " : "") + (bk.status === "cancelled" ? "cancelled" : "") });
    li.append(el("button", { type: "button", onclick: () => { selected = bk; renderAgenda(); renderCaller(); } },
      el("span", { class: "t" }, fmtTime(new Date(bk.start_at))),
      el("span", { class: "stack" },
        el("span", {}, bk.service ? `${who} · ${bk.service}` : who),
        el("span", { class: "muted small" }, (bk.mode === "presencial" ? "Presencial" : "En línea") + (bk.status === "cancelled" ? " · Cancelada" : "")))));
    ul.append(li);
  }
}

async function renderCaller() {
  show("caller-empty", !selected); show("caller", !!selected);
  if (!selected) return;
  const c = selected.caller || {};
  const full = [c.first_name, c.last_name].filter(Boolean).join(" ") || selected.title || c.email || "Sin nombre";
  $("caller-name").textContent = full;
  const s = new Date(selected.start_at), e = new Date(selected.end_at);
  $("caller-when").textContent = `${cap(s.toLocaleDateString("es", { weekday: "short", day: "numeric", month: "short" }))} · ${fmtTime(s)} – ${fmtTime(e)}`;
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
  const ph = $("photo");
  if (c.photo_url) { ph.style.backgroundImage = `url("${encodeURI(c.photo_url)}")`; ph.textContent = ""; }
  else { ph.style.backgroundImage = ""; ph.textContent = (c.first_name || "?").charAt(0).toUpperCase(); }
  $("f-first").textContent = c.first_name || "—";
  $("f-last").textContent = c.last_name || "—";
  $("f-dob").textContent = c.birth_date ? new Date(c.birth_date + "T12:00:00").toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" }) : "—";
  const a = age(c.birth_date); $("f-age").textContent = a !== null ? `${a} años` : "—";
  $("f-phone").replaceChildren(c.phone ? el("a", { href: "tel:" + c.phone.replace(/[^\d+]/g, "") }, c.phone) : "—");
  $("f-email").replaceChildren(c.email ? el("a", { href: "mailto:" + c.email }, c.email) : "—");
  $("f-sign").textContent = sign(c.birth_date) ? "Sol en " + sign(c.birth_date) : "Sin fecha de nacimiento";
  $("f-reason").textContent = selected.reason ? `"${selected.reason}"` : "No escribió nada.";
  const soc = $("f-social"); soc.replaceChildren();
  const ig = socialHref(c.instagram, "https://instagram.com/"), fb = socialHref(c.facebook, "https://facebook.com/");
  if (ig) soc.append(el("a", { class: "btn ghost", href: ig, target: "_blank", rel: "noopener noreferrer" }, "Instagram"));
  if (fb) soc.append(el("a", { class: "btn ghost", href: fb, target: "_blank", rel: "noopener noreferrer" }, "Facebook"));
  if (c.instagram && !ig) soc.append(el("span", { class: "small" }, "Instagram: " + c.instagram));
  if (c.facebook && !fb) soc.append(el("span", { class: "small" }, "Facebook: " + c.facebook));
  if (!c.instagram && !c.facebook) soc.append(el("span", { class: "muted small" }, "No compartió redes."));
  $("f-consent").textContent = selected.caller
    ? `${c.consent_data ? "✓" : "✗"} Datos para preparar la llamada · ${c.consent_transcript ? "✓ Acepta transcripción" : "✗ Sin transcripción"}`
    : "Cita añadida a mano en el panel (sin formulario).";
  await loadNotes();
}

async function loadNotes() {
  const list = $("notes-list"); list.replaceChildren();
  if (!selected?.caller_id) return;
  const { data: ids } = await sb.from("bookings").select("id").eq("caller_id", selected.caller_id);
  const { data } = await sb.from("session_notes").select("body, created_at").in("booking_id", (ids || []).map((x) => x.id)).order("created_at", { ascending: false });
  if (!data?.length) { list.append(el("li", { class: "muted" }, "Todavía no hay notas.")); return; }
  for (const n of data) list.append(el("li", {}, el("time", {}, new Date(n.created_at).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" })), n.body));
}

$("note-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = $("note").value.trim();
  if (!body || !selected) return;
  $("note-msg").textContent = "Guardando…";
  const { error } = await sb.from("session_notes").insert({ booking_id: selected.id, body });
  $("note-msg").textContent = error ? "No se guardó." : "Guardada.";
  if (!error) { $("note").value = ""; loadNotes(); }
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
      if (t.done) await stopTimer(t);
      renderTasks();
      await sb.from("day_tasks").update({ done: t.done }).eq("id", t.id);
    });
    const btn = el("button", { type: "button", class: "timer-btn" + (t.started_at ? " on" : ""), "aria-label": t.started_at ? "Pausar tiempo" : "Empezar tiempo" }, t.started_at ? "❚❚" : "▶");
    btn.addEventListener("click", async () => { if (t.started_at) await stopTimer(t); else await startTimer(t); renderTasks(); });
    if (t.done) btn.disabled = true;
    ul.append(el("li", { class: t.done ? "done" : "" },
      el("label", {}, cb, el("span", {}, t.label), el("span", { class: "m", "data-task": t.id }, `${mm(spent(t))} / ${t.minutes} min`)),
      btn));
  }
  $("tasks-count").textContent = `${done} de ${tasks.length}`;
  $("tasks-bar").style.width = tasks.length ? Math.round(done / tasks.length * 100) + "%" : "0";
  renderTaskTotals();
}
function renderTaskTotals() {
  if (!tasks.length) { $("tasks-left").textContent = "Añade lo que tienes que completar hoy."; return; }
  const worked = tasks.reduce((a, t) => a + spent(t), 0);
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
  if (!error) { tasks.push(data); $("task-label").value = ""; renderTasks(); }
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
  const start = new Date(day); start.setHours(h, m, 0, 0);
  const end = new Date(start.getTime() + mins * 60000);
  $("ip-msg").textContent = "Guardando…";
  const { data, error } = await sb.from("bookings").insert({
    title: name, reason: $("ip-note").value.trim() || null, start_at: start.toISOString(), end_at: end.toISOString(),
    status: "accepted", mode: "presencial",
  }).select("*, caller:callers(*)").single();
  if (error) { $("ip-msg").textContent = "No se guardó. Intenta de nuevo."; return; }
  $("ip-name").value = ""; $("ip-time").value = ""; $("ip-note").value = "";
  toggleInperson(false); selected = data; loadAll();
});

$("prev-day").addEventListener("click", () => { day = addDays(day, -1); selected = null; loadAll(); });
$("next-day").addEventListener("click", () => { day = addDays(day, 1); selected = null; loadAll(); });

// ---------- clock + countdown ----------
function tick() {
  const now = new Date();
  $("clock").textContent = fmtTime(now);
  const join = $("join-btn");
  if (!nextBooking) { $("countdown-label").textContent = "Próxima llamada"; $("countdown").textContent = "Ninguna"; join.hidden = true; return; }
  const s = new Date(nextBooking.start_at), e = new Date(nextBooking.end_at);
  const inCall = now >= s && now < e;
  const target = inCall ? e : s;
  let left = Math.max(0, Math.floor((target - now) / 1000));
  const d = Math.floor(left / 86400); left %= 86400;
  const p = (n) => String(n).padStart(2, "0");
  $("countdown-label").textContent = inCall ? "En llamada · termina en" : "Próxima llamada en";
  $("countdown").textContent = (d ? `${d}d ` : "") + `${p(Math.floor(left / 3600))}:${p(Math.floor(left / 60) % 60)}:${p(left % 60)}`;
  if (nextBooking.meeting_url) { join.href = nextBooking.meeting_url; join.hidden = false; } else join.hidden = true;
}
setInterval(() => { tick(); tickTasks(); }, 1000);
setInterval(() => { if (!$("app").hidden) loadAll(); }, 60000);
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") boot(); });
boot();
