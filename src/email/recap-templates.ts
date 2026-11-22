// Post-event host flow emails (Val, Nov 2026). Seeded into
// email_templates by migration AddPostEventRecapFlow so an admin can edit
// them, and also used as the fallback copy if a row is ever missing.
// Variables: {{hostName}} {{eventName}} {{businessName}} {{uploadLink}}
// {{deadlineDate}} {{dashboardLink}}.

const wrap = (inner: string) => `<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; color: #43352F;">
${inner}
</div>`;

const button = (href: string, label: string) =>
  `<p style="margin-top: 24px;">
    <a href="${href}" style="background:#C7653A;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;">${label}</a>
  </p>`;

const h1 = (text: string) => `<h1 style="color: #7A3C2C; font-size: 22px;">${text}</h1>`;

export interface RecapTemplateDef {
  key: string;
  name: string;
  subject: string;
  body: string;
}

export const RECAP_TEMPLATES: RecapTemplateDef[] = [
  {
    key: 'RECAP_REMINDER_1',
    name: 'Post-event: how did it go (Day 1)',
    subject: 'How did {{eventName}} go?',
    body: wrap(`  ${h1('How did {{eventName}} go?')}
  <p>Hi {{hostName}},</p>
  <p>{{businessName}} recently hosted {{eventName}} on Spotly, and we would love to see how it went.</p>
  <p>A few photos or a short recap help people decide whether to book your next event. It takes about two minutes.</p>
  ${button('{{uploadLink}}', 'Add your highlights')}
  <p style="margin-top: 24px;">No photos? You can add a short written recap instead, or tell us it is fine from your dashboard and we will leave it for now.</p>
  <p>The Spotly team</p>`),
  },
  {
    key: 'RECAP_REMINDER_2',
    name: 'Post-event: quick favour (Day 5)',
    subject: 'A quick favour: add a highlight from {{eventName}}',
    body: wrap(`  ${h1('A quick favour')}
  <p>Hi {{hostName}},</p>
  <p>People looking at {{businessName}} want to know what to expect before they book. Photos from {{eventName}} are the easiest way to show them.</p>
  <p>One photo is enough to start. A line or two about the evening works too.</p>
  ${button('{{uploadLink}}', 'Add a highlight')}
  <p style="margin-top: 24px;">If something is stopping you, such as a photo limit or an upload problem, just reply to this email and we will help.</p>`),
  },
  {
    key: 'RECAP_HELP_OFFER',
    name: 'Post-event: offer to help (Day 9, first event)',
    subject: 'Want a hand with {{eventName}}?',
    body: wrap(`  ${h1('Want a hand?')}
  <p>Hi {{hostName}},</p>
  <p>We noticed {{eventName}} does not have any highlights yet, so we will stop reminding you after this.</p>
  <p>If it helps, send us a couple of photos by replying to this email and we will add them to your profile for you. Or add them yourself any time:</p>
  ${button('{{uploadLink}}', 'Add highlights')}`),
  },
  {
    key: 'RECAP_THANKS',
    name: 'Post-event: highlights live (thank you)',
    subject: 'Your highlights are live',
    body: wrap(`  ${h1('Your highlights are live')}
  <p>Thanks, {{hostName}}. Your highlights from {{eventName}} are now on your {{businessName}} profile. People browsing Spotly can see them next to your upcoming events.</p>
  ${button('{{dashboardLink}}', 'View your profile')}`),
  },
  {
    key: 'RECAP_WARNING',
    name: 'Post-event: action needed (warning)',
    subject: 'Action needed by {{deadlineDate}}: add a highlight to keep publishing events',
    body: wrap(`  ${h1('Action needed by {{deadlineDate}}')}
  <p>Hi {{hostName}},</p>
  <p>We have not seen highlights from your last three events, including {{eventName}}. Highlights help people trust new hosts, and we ask every host to share them.</p>
  <p><strong>What to do:</strong> add one photo, video or written recap to your gallery by <strong>{{deadlineDate}}</strong>.</p>
  <p><strong>If you do not:</strong> you will not be able to publish new events until you add one. Your current events, bookings and profile will not change.</p>
  <p>If something is getting in the way, reply to this email and we will work it out with you.</p>
  ${button('{{uploadLink}}', 'Add a highlight')}`),
  },
  {
    key: 'RECAP_WARNING_FINAL',
    name: 'Post-event: 2 days left (final warning)',
    subject: '2 days left: add a highlight by {{deadlineDate}}',
    body: wrap(`  ${h1('2 days left')}
  <p>Hi {{hostName}},</p>
  <p>This is a final reminder. Adding one photo, video or written recap to your gallery by <strong>{{deadlineDate}}</strong> keeps publishing open for {{businessName}}.</p>
  <p>Your current events, bookings and profile stay as they are either way.</p>
  ${button('{{uploadLink}}', 'Add a highlight')}`),
  },
  {
    key: 'RECAP_PUBLISH_PAUSED',
    name: 'Post-event: publishing paused',
    subject: 'Publishing is paused for {{businessName}}',
    body: wrap(`  ${h1('Publishing is paused')}
  <p>Hi {{hostName}},</p>
  <p>Because we have not seen highlights from your recent events, publishing new events is paused for {{businessName}}. Your existing events and bookings are not affected.</p>
  <p>To lift the pause, add one highlight to your gallery. It takes effect right away.</p>
  ${button('{{uploadLink}}', 'Add a highlight')}`),
  },
  {
    key: 'RECAP_PUBLISH_RESTORED',
    name: 'Post-event: publishing restored',
    subject: 'Publishing is back on for {{businessName}}',
    body: wrap(`  ${h1('Publishing is back on')}
  <p>Publishing is back on for {{businessName}}. Thanks for adding your highlights.</p>
  ${button('{{dashboardLink}}', 'Go to your dashboard')}`),
  },
];
