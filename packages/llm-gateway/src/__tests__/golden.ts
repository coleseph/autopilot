/** Golden replay input for extractRequirements (a made-up posting, no real employer). */
export const GOLDEN_INPUT = {
  title: 'Senior Backend Engineer, Payments',
  description: [
    'Northwind Example Co. is hiring a Senior Backend Engineer for our payments platform.',
    '',
    'What you need:',
    '- 5+ years building backend services in Go or Java',
    '- Experience operating PostgreSQL at scale',
    '- Familiarity with Kubernetes',
    '- Authorized to work in the United States',
    '',
    'Nice to have:',
    '- Experience with Stripe or Adyen',
    '- AWS certification',
  ].join('\n'),
};

export const GOLDEN_OUTPUT = {
  requirements: [
    {
      text: '5+ years building backend services in Go or Java',
      kind: 'experience',
      required: true,
      years: 5,
    },
    { text: 'Operating PostgreSQL at scale', kind: 'skill', required: true, years: null },
    { text: 'Kubernetes', kind: 'skill', required: true, years: null },
    {
      text: 'Authorized to work in the United States',
      kind: 'authorization',
      required: true,
      years: null,
    },
    { text: 'Stripe or Adyen', kind: 'skill', required: false, years: null },
    { text: 'AWS certification', kind: 'certification', required: false, years: null },
  ],
  seniority: 'senior',
} as const;
