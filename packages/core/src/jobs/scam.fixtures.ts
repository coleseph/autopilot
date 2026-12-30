/**
 * Labelled postings for the scam score (CO-16 part 2). Written to look like real ones: the scams
 * follow the patterns the FTC and job boards publish (fee and equipment advances, fake check
 * deposits, chat-app interviews, look-alike apply hosts); the legitimate ones include the wording
 * that makes naive keyword lists misfire (equipment stipends, "we never ask for money", recruiters
 * who say "message us on Signal", a company on a free mail provider's own domain). A test asserts no
 * legitimate posting is flagged and nearly every scam is.
 */
import type { ScamInput } from './scam.js';

const base: ScamInput = {
  title: 'Software Engineer',
  description: 'We build payment tools for small businesses. You will work on our API.',
  applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
  companyDomain: 'acme.example',
  boardAts: 'greenhouse',
  seniority: null,
  compMin: null,
  compMax: null,
  compPeriod: null,
  compCurrency: null,
};
const p = (o: Partial<ScamInput>): ScamInput => ({ ...base, ...o });

export interface Labelled {
  readonly name: string;
  readonly input: ScamInput;
}

export const SCAMS: readonly Labelled[] = [
  {
    name: 'check deposit equipment advance',
    input: p({
      title: 'Remote Data Entry Clerk',
      description:
        'Work from home. We will send you a check to purchase your own equipment from our vendor. Deposit the check and wire the remaining funds to the vendor.',
    }),
  },
  {
    name: 'training fee before start',
    input: p({
      title: 'Customer Support Agent',
      description:
        'Paid training starts Monday. A refundable deposit of $150 covers your starter kit. You will be reimbursed after week two? No, the deposit is a one-time training fee.',
    }),
  },
  {
    name: 'buy your own laptop from recruiter',
    input: p({
      title: 'Remote Assistant',
      description:
        'You must buy your own laptop from our approved supplier before onboarding. Payment is by gift card.',
    }),
  },
  {
    name: 'registration fee',
    input: p({
      title: 'Package Handler',
      description:
        'Limited spots. Pay a small fee to secure your place in the program. Registration fee is $49.',
    }),
  },
  {
    name: 'background check fee paid by candidate',
    input: p({
      title: 'Data Analyst',
      description:
        'Candidates pay a background check fee of $80 by wire transfer to confirm the offer.',
    }),
  },
  {
    name: 'crypto payment for onboarding',
    input: p({
      title: 'Crypto Support Specialist',
      description: 'Send the onboarding payment in bitcoin to the address we email you.',
    }),
  },
  {
    name: 'telegram interview plus gmail',
    input: p({
      title: 'Online Marketing Assistant',
      description:
        'Earn $400 a day. To apply, message our recruiter on Telegram. Questions: hiring.amanda.lee@gmail.com',
    }),
  },
  {
    name: 'whatsapp interview plus yahoo',
    input: p({
      title: 'Remote Product Tester',
      description:
        'Interview is held on WhatsApp. Contact us at global.recruit2024@yahoo.com to begin.',
    }),
  },
  {
    name: 'whatsapp apply and look-alike host',
    input: p({
      title: 'Social Media Rater',
      description: 'Reach our manager on WhatsApp to apply today.',
      applyUrl: 'https://acme-careers.jobs-apply.top/apply',
    }),
  },
  {
    name: 'look-alike ats host with free mail',
    input: p({
      title: 'Operations Associate',
      description: 'Send your resume to talent.acme@outlook.com for a same-day offer.',
      applyUrl: 'https://greenhouse-io.apply-now.net/acme/1',
    }),
  },
  {
    name: 'wrong ats host and chat interview',
    input: p({
      title: 'Project Coordinator',
      description: 'We interview by chat only. Add our recruiter on Telegram to start.',
      applyUrl: 'https://jobs.lever.co/acme/1',
    }),
  },
  {
    name: 'junior role at absurd pay and free mail',
    input: p({
      title: 'Junior Data Entry',
      seniority: 'junior',
      compMin: 400_000,
      compMax: 900_000,
      compPeriod: 'year',
      compCurrency: 'USD',
      description: 'No experience needed. Email resume to jobs.global@gmail.com.',
    }),
  },
  {
    name: 'intern at hourly pay far above band with fee',
    input: p({
      title: 'Intern',
      seniority: 'intern',
      compMin: 312_000,
      compMax: 624_000,
      compPeriod: 'hour',
      compCurrency: 'USD',
      description: 'Pay a processing fee to receive your intern kit.',
    }),
  },
  {
    name: 'security deposit for equipment',
    input: p({
      title: 'Virtual Receptionist',
      description: 'A security deposit for company equipment is required, returned after 90 days.',
    }),
  },
  {
    name: 'reshipping with check cashing',
    input: p({
      title: 'Logistics Assistant',
      description:
        'Receive parcels at home and forward them. A cashier check covers shipping; deposit the check first.',
    }),
  },
  {
    name: 'gift card purchases for the boss',
    input: p({
      title: 'Executive Personal Assistant',
      description: 'Buy gift card codes for clients and send the codes by text. We refund weekly.',
    }),
  },
  {
    name: 'telegram only and mismatched ats',
    input: p({
      title: 'Brand Ambassador',
      description: 'Text our team lead on Telegram to receive your assignment.',
      boardAts: 'ashby',
      applyUrl: 'https://boards.greenhouse.io/x/1',
    }),
  },
  {
    name: 'application fee for visa processing',
    input: p({
      title: 'Warehouse Associate',
      description:
        'Overseas candidates welcome. Application fee covers visa sponsorship letter and is non-refundable.',
    }),
  },
  {
    name: 'starter kit fee',
    input: p({
      title: 'Sales Representative',
      description: 'Starter kit fee of $199 is deducted from your first week.',
    }),
  },
  {
    name: 'wechat interview with hotmail',
    input: p({
      title: 'Translation Assistant',
      description: 'Contact us on WeChat to begin the interview. hr.dept@hotmail.com',
    }),
  },
];

export const LEGIT: readonly Labelled[] = [
  { name: 'plain engineer posting', input: p({}) },
  {
    name: 'equipment stipend',
    input: p({
      description:
        'We provide a laptop and a $1,500 home office stipend. Equipment purchases are reimbursed.',
    }),
  },
  {
    name: 'we never ask for money',
    input: p({
      description:
        'Beware of scams. We never ask candidates for money, a fee or a deposit at any stage.',
    }),
  },
  {
    name: 'no fees statement',
    input: p({
      description: 'Our process has no fees and no hidden costs. Equipment is provided.',
    }),
  },
  {
    name: 'recruiter prefers signal for security work',
    input: p({
      title: 'Security Engineer',
      description:
        'Our security team uses Signal internally. You will build end-to-end encrypted messaging.',
    }),
  },
  {
    name: 'product that integrates with whatsapp',
    input: p({
      title: 'Backend Engineer, Messaging',
      description:
        'You will build our WhatsApp and Telegram integrations for customer support teams.',
    }),
  },
  {
    name: 'fintech job about wire transfers',
    input: p({
      title: 'Payments Engineer',
      description:
        'Build wire transfer and ACH rails for our customers. Deep knowledge of banking APIs helps.',
    }),
  },
  {
    name: 'crypto company',
    input: p({
      title: 'Smart Contract Engineer',
      description:
        'We are a crypto exchange. You will work on bitcoin custody and wallet services.',
    }),
  },
  {
    name: 'gift card product',
    input: p({
      title: 'Product Manager, Gift Cards',
      description: 'You will own our gift card product line and its partner integrations.',
    }),
  },
  {
    name: 'senior at high but real pay',
    input: p({
      title: 'Senior Staff Engineer',
      seniority: 'senior',
      compMin: 280_000,
      compMax: 420_000,
      compPeriod: 'year',
      compCurrency: 'USD',
    }),
  },
  {
    name: 'mid engineer at big tech pay',
    input: p({
      title: 'Software Engineer II',
      seniority: 'mid',
      compMin: 190_000,
      compMax: 260_000,
      compPeriod: 'year',
      compCurrency: 'USD',
    }),
  },
  {
    name: 'junior engineer at good pay',
    input: p({
      title: 'Junior Developer',
      seniority: 'junior',
      compMin: 90_000,
      compMax: 130_000,
      compPeriod: 'year',
      compCurrency: 'USD',
    }),
  },
  {
    name: 'intern hourly',
    input: p({
      title: 'Software Engineering Intern',
      seniority: 'intern',
      compMin: 93_600,
      compMax: 124_800,
      compPeriod: 'hour',
      compCurrency: 'USD',
    }),
  },
  {
    name: 'pay in another currency is not scored',
    input: p({
      title: 'Junior Analyst',
      seniority: 'junior',
      compMin: 4_000_000,
      compMax: 6_000_000,
      compPeriod: 'year',
      compCurrency: 'JPY',
    }),
  },
  {
    name: 'company on its own domain',
    input: p({
      applyUrl: 'https://careers.acme.example/jobs/42',
      boardAts: 'lever',
    }),
  },
  {
    name: 'lever posting on lever',
    input: p({ boardAts: 'lever', applyUrl: 'https://jobs.lever.co/acme/abc' }),
  },
  {
    name: 'ashby posting on ashby',
    input: p({ boardAts: 'ashby', applyUrl: 'https://jobs.ashbyhq.com/acme/abc' }),
  },
  {
    name: 'no apply url',
    input: p({ applyUrl: null }),
  },
  {
    name: 'unknown board ats is not a mismatch',
    input: p({ boardAts: null, applyUrl: 'https://apply.workable.com/acme/j/1' }),
  },
  {
    name: 'a gmail address for a tiny company contact',
    input: p({
      description:
        'We are a four-person studio. Questions about the role? Write to studio@gmail.com.',
    }),
  },
  {
    name: 'press contact in a free mail domain only',
    input: p({
      description:
        'Founder is reachable at founder@yahoo.com for referrals. We interview by video.',
    }),
  },
  {
    name: 'telegram mentioned in the product only',
    input: p({
      description: 'Our bot lives in Telegram. Apply through the form below.',
    }),
  },
  {
    name: 'fee mention from a fee-based product',
    input: p({
      title: 'Billing Engineer',
      description:
        'Our platform calculates processing fees and registration fees for schools. You will own that service.',
    }),
  },
  {
    name: 'fee mention in a denied sentence',
    input: p({
      description: 'You do not pay any application fee. We do not ask for a deposit. Ever.',
    }),
  },
  {
    name: 'security deposit in a real estate role',
    input: p({
      title: 'Property Manager',
      description:
        "You will handle lease paperwork, including each tenant's security deposit ledger.",
    }),
  },
  {
    name: 'relocation reimbursed',
    input: p({ description: 'Relocation costs and equipment purchases are reimbursed in full.' }),
  },
  {
    name: 'remote role with video interviews',
    input: p({
      title: 'Customer Success Manager',
      description:
        'Fully remote. Interviews are on Zoom. Reach the recruiting team at jobs@acme.example.',
    }),
  },
  {
    name: 'hourly warehouse role',
    input: p({
      title: 'Warehouse Associate',
      compMin: 39_520,
      compMax: 49_920,
      compPeriod: 'hour',
      compCurrency: 'USD',
      description: 'Pick and pack orders. Steel-toe boots are provided by the company.',
    }),
  },
  {
    name: 'nursing role with licence',
    input: p({
      title: 'Registered Nurse',
      description: 'Active state licence required. License renewal fees are paid by us.',
    }),
  },
  {
    name: 'bank teller mention of cashier',
    input: p({
      title: 'Bank Teller',
      description:
        'Greet customers and process transactions at the teller line. Cashier experience is a plus.',
    }),
  },
  {
    name: 'data scientist with long description',
    input: p({
      title: 'Data Scientist',
      description: `${'We use statistics and machine learning to improve search. '.repeat(40)}Apply on this page.`,
    }),
  },
  {
    name: 'support lead',
    input: p({
      title: 'Support Lead',
      description:
        'Lead a team of eight agents. Weekly one-on-ones, coaching, and a monthly report.',
    }),
  },
  {
    name: 'finance analyst wire team',
    input: p({
      title: 'Treasury Analyst',
      description:
        'Prepare daily cash positions and release wire transfer batches after dual approval.',
    }),
  },
  {
    name: 'director level high pay',
    input: p({
      title: 'Director of Engineering',
      seniority: null,
      compMin: 300_000,
      compMax: 450_000,
      compPeriod: 'year',
      compCurrency: 'USD',
    }),
  },
  {
    name: 'monthly pay for a mid role',
    input: p({
      title: 'Software Engineer',
      seniority: 'mid',
      compMin: 144_000,
      compMax: 216_000,
      compPeriod: 'month',
      compCurrency: 'USD',
    }),
  },
  {
    name: 'ghostwriter mention of signal',
    input: p({
      title: 'Journalist',
      description: 'Source protection matters here; we use Signal and SecureDrop for tips.',
    }),
  },
  {
    name: 'free mail words without an address',
    input: p({ description: 'Our team uses gmail.com style tools daily and Google Workspace.' }),
  },
  {
    name: 'internal referral program',
    input: p({
      description:
        'Employees earn a referral bonus. Referrals can be sent to the recruiting inbox.',
    }),
  },
  {
    name: 'trainee program pays you',
    input: p({
      title: 'Trainee Electrician',
      description: 'Paid apprenticeship. Tools and training are provided at no cost to you.',
    }),
  },
];
