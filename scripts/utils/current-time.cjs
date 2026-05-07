const now = new Date();
const arg = new Date(now.toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }));

const pad = n => String(n).padStart(2, '0');
const h = arg.getHours();

const sesion =
  h >= 21 || h < 6  ? 'Asia       (21:00–06:00 ART)' :
  h >= 6  && h < 13 ? 'Europa     (04:00–13:00 ART)' :
  h >= 13 && h < 19 ? 'EEUU       (10:00–19:00 ART)' :
                      'Transición (fuera de sesión principal)';

// Funding cada 4 horas UTC: 00:00, 04:00, 08:00, 12:00, 16:00, 20:00
// En ART (UTC-3):           21:00, 01:00, 05:00, 09:00, 13:00, 17:00
const fundingHorasART = [21, 1, 5, 9, 13, 17];
const nextFunding = fundingHorasART.map(fh => {
  const d = new Date(arg);
  d.setHours(fh, 0, 0, 0);
  if (d <= arg) d.setDate(d.getDate() + 1);
  const diff = Math.round((d - arg) / 60000);
  return { hora: `${pad(fh)}:00 ART`, mins: diff };
}).sort((a, b) => a.mins - b.mins)[0];

const mins = nextFunding.mins;
const tiempoStr = `${Math.floor(mins/60)}h ${pad(mins%60)}m`;

console.log(`ART:     ${pad(arg.getHours())}:${pad(arg.getMinutes())}:${pad(arg.getSeconds())} — ${arg.toLocaleDateString('es-AR')}`);
console.log(`UTC:     ${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}`);
console.log(`Sesión:  ${sesion}`);
console.log(`Funding: cada 4h — próximo a las ${nextFunding.hora} (en ${tiempoStr})`);
