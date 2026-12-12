// SpacioDual.com — shared behavior
// ---- Booking (Cal.com) ----
// Fill in CAL_LINK to turn on online booking, e.g. "spaciodual/sesion-60-min"
// (or "team/<team>/<event>" for a team event). Leave null to show the
// "coming soon" message instead.
var CAL_LINK = "team/spaciodual/llamada-de-descubrimiento";
// Identifier of the required booking question in Cal.com ("Servicio solicitado").
var CAL_SERVICE_FIELD = "servicio";

// ---- Social links ----
// Paste the page URLs here once the accounts exist. Empty = icon hidden.
var SOCIAL = {
  facebook: "",
  instagram: ""
};

function setupSocial() {
  document.querySelectorAll('[data-social]').forEach(function (a) {
    var url = SOCIAL[a.getAttribute('data-social')];
    if (url) { a.href = url; } else { a.style.display = 'none'; }
  });
}

function loadCal() {
  (function (C, A, L) { var p = function (a, ar) { a.q.push(ar); }; var d = C.document; C.Cal = C.Cal || function () { var cal = C.Cal; var ar = arguments; if (!cal.loaded) { cal.ns = {}; cal.q = cal.q || []; d.head.appendChild(d.createElement("script")).src = A; cal.loaded = true; } if (ar[0] === L) { var api = function () { p(api, arguments); }; var namespace = ar[1]; api.q = api.q || []; if (typeof namespace === "string") { cal.ns[namespace] = cal.ns[namespace] || api; p(cal.ns[namespace], ar); p(cal, ["initNamespace", namespace]); } else p(cal, ar); return; } p(cal, ar); }; })(window, "https://app.cal.com/embed/embed.js", "init");
  Cal("init", { origin: "https://app.cal.com" });
  Cal("ui", { theme: "light", cssVarsPerTheme: { light: { "cal-brand": "#417571" } }, hideEventTypeDetails: false, layout: "month_view" });
}

function setupBooking() {
  if (!CAL_LINK) return;
  loadCal();

  // Service pages: open the scheduler as a popup, with the service pre-filled.
  document.querySelectorAll('[data-servicio]').forEach(function (btn) {
    var config = { layout: "month_view", theme: "light" };
    config[CAL_SERVICE_FIELD] = btn.dataset.servicio;
    btn.setAttribute('data-cal-link', CAL_LINK);
    btn.setAttribute('data-cal-config', JSON.stringify(config));
    btn.addEventListener('click', function (e) { e.preventDefault(); });
  });

  // book.html: show the scheduler inline instead of the fallback text.
  var inline = document.getElementById('cal-inline');
  if (inline) {
    inline.hidden = false;
    var fallback = document.querySelector('.booking-fallback');
    if (fallback) fallback.hidden = true;
    Cal("inline", { elementOrSelector: "#cal-inline", calLink: CAL_LINK, config: { layout: "month_view", theme: "light" } });
  }
}

document.addEventListener('DOMContentLoaded', function () {
  setupBooking();
  setupSocial();
  var header = document.querySelector('.site-header');

  function updateSolid() {
    if (!header || header.dataset.alwaysSolid === 'true') return;
    if (window.scrollY > 60) {
      header.classList.add('is-solid');
    } else {
      header.classList.remove('is-solid');
    }
  }
  updateSolid();
  window.addEventListener('scroll', updateSolid, { passive: true });

  // Static booking / store forms: prevent submission, show inline confirmation
  document.querySelectorAll('.form-mock').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var note = form.querySelector('.form-mock-note');
      if (note) {
        note.textContent = 'Este es un formulario de demostración estática — no se envía ningún dato. En el sitio real esto enviaría tu solicitud.';
        note.style.display = 'block';
      }
    });
  });

  document.querySelectorAll('.mock-add-to-cart').forEach(function (btn) {
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      var original = btn.textContent;
      btn.textContent = 'Demo only';
      setTimeout(function () { btn.textContent = original; }, 1400);
    });
  });

  // Two-step checkout: payment -> date/time (both static demo panels)
  var checkoutForm = document.querySelector('.checkout-form');
  if (checkoutForm) {
    var panels = checkoutForm.querySelectorAll('.checkout-panel');
    var indicators = document.querySelectorAll('.checkout-step-indicator');

    function goToStep(step) {
      panels.forEach(function (panel) {
        panel.classList.toggle('is-active', panel.dataset.step === String(step));
      });
      indicators.forEach(function (ind) {
        ind.classList.toggle('is-active', ind.dataset.stepIndicator === String(step));
      });
    }

    var nextBtn = checkoutForm.querySelector('.checkout-next');
    if (nextBtn) {
      nextBtn.addEventListener('click', function () { goToStep(2); });
    }
    var backBtn = checkoutForm.querySelector('.checkout-back');
    if (backBtn) {
      backBtn.addEventListener('click', function () { goToStep(1); });
    }
  }

  document.querySelectorAll('.time-slot').forEach(function (slot) {
    slot.addEventListener('click', function () {
      slot.parentElement.querySelectorAll('.time-slot').forEach(function (s) {
        s.classList.remove('is-selected');
      });
      slot.classList.add('is-selected');
    });
  });
});
