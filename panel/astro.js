// Sun, Moon and Rising signs from birth date, time and place. Tropical zodiac.
// Short-series formulas (Meeus): good to a small fraction of a degree, enough to name the sign.
const SIGNS = ["Aries", "Tauro", "Géminis", "Cáncer", "Leo", "Virgo", "Libra", "Escorpio", "Sagitario", "Capricornio", "Acuario", "Piscis"];
const R = Math.PI / 180;
const norm = (x) => ((x % 360) + 360) % 360;
const signOf = (lon) => SIGNS[Math.floor(norm(lon) / 30)];

function julian(ms) { return ms / 86400000 + 2440587.5; }

function sunLon(jd) {
  const T = (jd - 2451545) / 36525;
  const L0 = 280.46646 + 36000.76983 * T;
  const M = (357.52911 + 35999.05029 * T) * R;
  const C = (1.914602 - 0.004817 * T) * Math.sin(M) + 0.019993 * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const om = (125.04 - 1934.136 * T) * R;
  return norm(L0 + C - 0.00569 - 0.00478 * Math.sin(om));
}

function moonLon(jd) {
  const T = (jd - 2451545) / 36525;
  const L = 218.3164477 + 481267.88123421 * T;
  const D = (297.8501921 + 445267.1114034 * T) * R;
  const M = (357.5291092 + 35999.0502909 * T) * R;
  const Mp = (134.9633964 + 477198.8675055 * T) * R;
  const F = (93.272095 + 483202.0175233 * T) * R;
  const s = Math.sin;
  return norm(L + 6.288774 * s(Mp) + 1.274027 * s(2 * D - Mp) + 0.658314 * s(2 * D) + 0.213618 * s(2 * Mp)
    - 0.185116 * s(M) - 0.114332 * s(2 * F) + 0.058793 * s(2 * D - 2 * Mp) + 0.057066 * s(2 * D - M - Mp)
    + 0.053322 * s(2 * D + Mp) + 0.045758 * s(2 * D - M) - 0.040923 * s(M - Mp) - 0.03472 * s(D)
    - 0.030383 * s(M + Mp) + 0.015327 * s(2 * D - 2 * F) - 0.012528 * s(Mp + 2 * F) + 0.01098 * s(Mp - 2 * F)
    + 0.010675 * s(4 * D - Mp) + 0.010034 * s(3 * Mp) + 0.008548 * s(4 * D - 2 * Mp) - 0.007888 * s(2 * D + M - Mp)
    - 0.006766 * s(2 * D + M) - 0.005163 * s(D - Mp) + 0.004987 * s(D + M) + 0.004036 * s(2 * D - M + Mp));
}

function ascendant(jd, lat, lng) {
  const T = (jd - 2451545) / 36525;
  const gmst = 280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T;
  const th = norm(gmst + lng) * R;
  const eps = (23.4392911 - 0.0130042 * T) * R;
  return norm(Math.atan2(Math.cos(th), -(Math.sin(th) * Math.cos(eps) + Math.tan(lat * R) * Math.sin(eps))) / R);
}

// Offset (ms) of an IANA time zone at a given instant, from the browser's own tz database.
function tzOffset(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - ms;
}
function localToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let ms = guess - tzOffset(guess, tz);
  ms = guess - tzOffset(ms, tz);
  return ms;
}

// c: caller row. Returns { sun, moon, rising } each { sign, sure, note }.
export function chart(c) {
  if (!c?.birth_date) return null;
  const [y, m, d] = c.birth_date.split("-").map(Number);
  const tz = c.birth_tz || "America/Puerto_Rico";
  const hasTime = !!c.birth_time && !c.birth_time_unknown;
  const out = {};
  if (hasTime && c.birth_tz) {
    const [h, mi] = c.birth_time.split(":").map(Number);
    const jd = julian(localToUtc(y, m, d, h, mi, tz));
    out.sun = { sign: signOf(sunLon(jd)), sure: true };
    out.moon = { sign: signOf(moonLon(jd)), sure: true };
    if (c.birth_lat != null) {
      const asc = ascendant(jd, c.birth_lat, c.birth_lng), inSign = asc % 30;
      // within 1 degree of a sign change, a few minutes' error in the birth time flips it: say so
      out.rising = inSign < 1 || inSign > 29
        ? { sign: `${signOf(asc)} (en el borde con ${signOf(inSign < 1 ? asc - 1.5 : asc + 1.5)})`, sure: false, note: "revisa la hora exacta" }
        : { sign: signOf(asc), sure: true };
    } else out.rising = null;
    return out;
  }
  // No exact time (or no place yet): check the whole day and say when the sign is not certain.
  const a = julian(localToUtc(y, m, d, 0, 0, tz)), b = julian(localToUtc(y, m, d, 23, 59, tz));
  const pair = (fn) => {
    const s1 = signOf(fn(a)), s2 = signOf(fn(b));
    return s1 === s2 ? { sign: s1, sure: true } : { sign: `${s1} o ${s2}`, sure: false, note: "depende de la hora" };
  };
  out.sun = pair(sunLon);
  out.moon = pair(moonLon);
  out.rising = null;
  return out;
}

// Quick self-check numbers for tests (not used by the page).
export const _test = { sunLon, moonLon, ascendant, julian, localToUtc };
