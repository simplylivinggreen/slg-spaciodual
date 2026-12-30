// Sends the questionnaire to the CRM (Supabase edge function "solicitud").
(function () {
  var URL_ = 'https://umjfqwvbcbixkhiyfdhi.supabase.co/functions/v1/solicitud';
  var form = document.getElementById('q'), msg = document.getElementById('msg'), btn = document.getElementById('sigue');
  var ERR = { nombre: 'Escribe tu nombre.', correo: 'Escribe un correo válido.', whatsapp: 'Escribe tu WhatsApp con el código de país, por ejemplo +1 787 000 0000.', cambio: 'Cuéntame un poco sobre esto.', acepta: 'Necesito tu permiso para guardar tus respuestas.' };

  // One step per page. Each step is an entry in the browser history, so the browser's back button works too.
  var steps = [].slice.call(form.querySelectorAll('.step')), LAST = steps.length, step = 1;
  var back = document.getElementById('atras'), intro = document.getElementById('intro');
  function show(n) {
    step = n; msg.textContent = '';
    steps.forEach(function (s, i) { s.hidden = i !== n - 1; });
    form.querySelectorAll('.bar i').forEach(function (b, i) { b.classList.toggle('on', i < n); });
    document.getElementById('paso').textContent = 'Paso ' + n + ' de ' + LAST;
    intro.classList.toggle('small', n > 1);
    back.hidden = n === 1;
    document.getElementById('aviso').hidden = n < LAST;
    btn.textContent = n < LAST ? 'Siguiente' : 'Enviar cuestionario';
    if (n === LAST) window.captchaReady();
  }
  function go(n) {
    show(n);
    window.scrollTo({ top: 0, behavior: 'instant' });
    steps[n - 1].querySelector('legend').focus({ preventScroll: true });
  }
  function stepOf(name) { return +form.querySelector('[data-f="' + name + '"]').closest('.step').dataset.step; }
  back.addEventListener('click', function () { history.back(); });
  window.addEventListener('popstate', function (e) { if (!form.hidden) go((e.state && e.state.step) || 1); });
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  history.replaceState({ step: 1 }, '');

  // Cloudflare Turnstile: checks that a person is sending this. The server refuses anything without it.
  var box = document.getElementById('captcha'), token = '', widget = null, broken = false;
  var NO_LOAD = 'No se pudo cargar la verificación de seguridad. Recarga la página o prueba con otro navegador. Si sigue igual, escribe a patria@spaciodual.com.';
  function clearCheck() { token = ''; if (widget !== null) window.turnstile.reset(widget); }
  window.captchaReady = function () {
    if (step < LAST || widget !== null || !window.turnstile) return; // shown on the last step only
    widget = window.turnstile.render(box, {
      sitekey: box.dataset.sitekey, language: 'es', theme: 'light', size: 'flexible',
      callback: function (t) { token = t; broken = false; msg.textContent = ''; },
      'expired-callback': clearCheck,
      'error-callback': function () { token = ''; broken = true; }
    });
  };
  var s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=captchaReady';
  s.async = true; s.onerror = function () { broken = true; }; document.head.append(s);

  function mark(name, text) {
    var box = form.querySelector('[data-f="' + name + '"]'), old = box.querySelector('.err'), input = box.querySelector('input,textarea');
    if (old) old.remove();
    box.classList.toggle('bad', !!text);
    if (!text) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); return; }
    var p = document.createElement('p'); p.className = 'err'; p.id = 'err-' + name; p.textContent = text; box.append(p);
    input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', p.id);
  }
  function check(name) {
    var i = form.elements[name], ok = i.type === 'checkbox' ? i.checked : i.value.trim() && i.checkValidity();
    if (name === 'whatsapp') ok = /^[+\d\s().-]+$/.test(i.value) && /^\d{8,15}$/.test(i.value.replace(/\D/g, ''));
    mark(name, ok ? '' : ERR[name]); return !!ok;
  }
  form.addEventListener('input', function (e) { if (e.target.getAttribute('aria-invalid')) check(e.target.name); });

  form.addEventListener('submit', async function (e) {
    e.preventDefault(); msg.textContent = '';
    var bad = Object.keys(ERR).filter(function (n) { return (step === LAST || stepOf(n) === step) && !check(n); });
    if (bad.length) { if (stepOf(bad[0]) !== step) show(stepOf(bad[0])); form.elements[bad[0]].focus(); return; }
    if (step < LAST) { history.pushState({ step: step + 1 }, ''); go(step + 1); return; }
    if (!token) { msg.textContent = broken ? NO_LOAD : 'Falta la verificación de seguridad. Espera unos segundos, complétala si te lo pide y vuelve a enviar.'; return; }
    var d = new FormData(form), body = { v: 2, turnstile: token };
    ['nombre', 'correo', 'whatsapp', 'lugar', 'cambio', 'meta', 'intentado', 'freno', 'servicio', 'previo', 'funciono', 'horarios', 'compromiso', 'algo_mas', 'website'].forEach(function (k) { body[k] = d.get(k) || ''; });
    body.areas = d.getAll('areas'); body.acepta = true;
    var label = btn.textContent; btn.disabled = back.disabled = true; btn.textContent = 'Enviando…';
    try {
      var r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw r.status;
      form.hidden = true; intro.hidden = true;
      var done = document.getElementById('done'); done.hidden = false; window.scrollTo(0, 0); done.focus({ preventScroll: true });
    } catch (s) {
      msg.textContent = s === 429 ? 'Ya recibimos varias respuestas en poco tiempo. Intenta más tarde o escribe a patria@spaciodual.com.'
        : 'No se pudo enviar. Tus respuestas siguen aquí: intenta otra vez o escribe a patria@spaciodual.com.';
      if (s === 403) msg.textContent = 'La verificación de seguridad venció. Espera a que termine otra vez y vuelve a enviar.';
      clearCheck(); // each check works only once
      btn.disabled = back.disabled = false; btn.textContent = label;
    }
  });
})();
