// Sends the questionnaire to the CRM (Supabase edge function "solicitud").
(function () {
  var URL_ = 'https://umjfqwvbcbixkhiyfdhi.supabase.co/functions/v1/solicitud';
  var form = document.getElementById('q'), msg = document.getElementById('msg'), btn = form.querySelector('button[type=submit]');
  var ERR = { nombre: 'Escribe tu nombre.', correo: 'Escribe un correo válido.', cambio: 'Cuéntame un poco sobre esto.', acepta: 'Necesito tu permiso para guardar tus respuestas.' };

  // Cloudflare Turnstile: checks that a person is sending this. The server refuses anything without it.
  var box = document.getElementById('captcha'), token = '', widget = null, broken = false;
  var NO_LOAD = 'No se pudo cargar la verificación de seguridad. Recarga la página o prueba con otro navegador. Si sigue igual, escribe a soporte@spaciodual.com.';
  function clearCheck() { token = ''; if (widget !== null) window.turnstile.reset(widget); }
  window.captchaReady = function () {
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
    mark(name, ok ? '' : ERR[name]); return !!ok;
  }
  form.addEventListener('input', function (e) { if (e.target.getAttribute('aria-invalid')) check(e.target.name); });

  form.addEventListener('submit', async function (e) {
    e.preventDefault(); msg.textContent = '';
    var bad = Object.keys(ERR).filter(function (n) { return !check(n); });
    if (bad.length) { form.elements[bad[0]].focus(); return; }
    if (!token) { msg.textContent = broken ? NO_LOAD : 'Falta la verificación de seguridad. Espera unos segundos, complétala si te lo pide y vuelve a enviar.'; return; }
    var d = new FormData(form), body = { turnstile: token };
    ['nombre', 'correo', 'cambio', 'tiempo', 'intentado', 'modalidad', 'algo_mas', 'website'].forEach(function (k) { body[k] = d.get(k) || ''; });
    body.explorar = d.getAll('explorar'); body.acepta = true;
    var label = btn.textContent; btn.disabled = true; btn.textContent = 'Enviando…';
    try {
      var r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw r.status;
      form.hidden = true; document.getElementById('intro').hidden = true;
      var done = document.getElementById('done'); done.hidden = false; window.scrollTo(0, 0); done.focus({ preventScroll: true });
    } catch (s) {
      msg.textContent = s === 429 ? 'Ya recibimos varias respuestas en poco tiempo. Intenta más tarde o escribe a soporte@spaciodual.com.'
        : 'No se pudo enviar. Tus respuestas siguen aquí: intenta otra vez o escribe a soporte@spaciodual.com.';
      if (s === 403) msg.textContent = 'La verificación de seguridad venció. Espera a que termine otra vez y vuelve a enviar.';
      clearCheck(); // each check works only once
      btn.disabled = false; btn.textContent = label;
    }
  });
})();
