const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * How long a machine ran, 'h:mm', from its start and end time. An end before
 * the start is the next morning. Empty until both are there.
 * Mirrored in client/src/lib/plant.js.
 */
function runTime(start, end) {
  const [a, b] = [mins(start), mins(end)];
  if (a === null || b === null || a === b) return '';
  const ran = (b - a + 1440) % 1440;
  return `${Math.floor(ran / 60)}:${String(ran % 60).padStart(2, '0')}`;
}

module.exports = { runTime };
