// The platform's identity. Change the name here (or set PLATFORM_NAME on the server) and it changes everywhere.
const clean = (s, n) => String(s || '').trim().slice(0, n);
module.exports = {
  name: clean(process.env.PLATFORM_NAME, 40) || 'Hotsip',
  tagline: 'Order ahead. Skip the queue.',
  // Instagram handle of the platform, without the @. Set PLATFORM_INSTAGRAM on the server when it exists.
  instagram: clean(process.env.PLATFORM_INSTAGRAM, 40).replace(/^@/, ''),
  // Each member's Instagram username (without @): fill in the quotes below, or set env vars TEAM_IG_1, TEAM_IG_2, TEAM_IG_3.
  team: [
    { name: 'Pulkit Singh', role: 'Tech support & admin', instagram: '', blurb: 'Builds and runs the platform, sets up every cafe and fixes technical problems.' },
    { name: 'Deepanshu Gupta', role: 'Marketing support', instagram: '', blurb: 'Helps cafes spread the word and bring regular customers back.' },
    { name: 'Yaashika Maheshwal', role: 'Marketing & social media', instagram: '', blurb: 'Looks after our marketing and social media, including Instagram.' },
  ],
};
module.exports.team.forEach((m, i) => { m.instagram = clean(process.env['TEAM_IG_' + (i + 1)] || m.instagram, 40).replace(/^@/, ''); });
