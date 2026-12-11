import { DateTime } from 'luxon';
import { hashEmbedding, listingEmbeddingText } from './embeddings';
import type { DataStore } from './store';
import { estimateCost } from './usage';
import type {
  AssistantConfig,
  BusinessHours,
  Call,
  Lead,
  Listing,
  NotificationRow,
  Organization,
  PhoneNumber,
  Showing,
  Stage,
  TranscriptTurn,
  UsageMonthly,
} from './types';
import { isWithinBusinessHours, monthStart, spokenAddress, spokenPrice } from './util';

export const DEMO_ORG_ID = '00000000-0000-4000-8000-000000000001';
export const DEMO_PHONE = '+15125550100';

export interface SeedData {
  organization: Organization;
  phone: PhoneNumber;
  config: AssistantConfig;
  listings: Listing[];
  leads: Lead[];
  calls: Call[];
  showings: Showing[];
  notifications: NotificationRow[];
  usage: UsageMonthly;
}

function rng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PHOTO = (id: string) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1200&q=70`;
const P = {
  house1: 'photo-1568605114967-8130f3a36994',
  house2: 'photo-1564013799919-ab600027ffc6',
  house3: 'photo-1512917774080-9991f1c4c750',
  house4: 'photo-1600585154340-be6161a56a0c',
  house5: 'photo-1600596542815-ffad4c1539a9',
  house6: 'photo-1480074568708-e7b720bb3f09',
  house7: 'photo-1613490493576-7fde63acd811',
  apt1: 'photo-1502672260266-1c1ef2d93688',
  apt2: 'photo-1522708323590-d24dbb6b0267',
  apt3: 'photo-1560448204-e02f11c3d0e2',
  apt4: 'photo-1493809842364-78817add7ffb',
  bld: 'photo-1545324418-cc1a3fa10c00',
};

const HOURS: BusinessHours = {
  mon: [{ start: '09:00', end: '18:00' }],
  tue: [{ start: '09:00', end: '18:00' }],
  wed: [{ start: '09:00', end: '18:00' }],
  thu: [{ start: '09:00', end: '18:00' }],
  fri: [{ start: '09:00', end: '18:00' }],
  sat: [{ start: '10:00', end: '14:00' }],
  sun: [],
};

type L = Omit<Listing, 'organization_id' | 'created_at' | 'updated_at' | 'embedding' | 'id'>;
const LISTING_DATA: L[] = [
  {
    address: '42 Maple Street',
    neighborhood: 'Hyde Park',
    city: 'Austin',
    price: 1_250_000,
    listing_type: 'sale',
    property_type: 'house',
    beds: 4,
    baths: 3,
    sqft: 2850,
    lot_size: 7200,
    year_built: 1938,
    hoa_fees: null,
    parking: '2-car detached garage',
    pet_policy: null,
    amenities: [
      'Renovated kitchen',
      'Original hardwood floors',
      'Screened back porch',
      'Mature pecan trees',
      'Home office',
    ],
    description:
      'A beautifully restored 1938 bungalow on a tree-lined Hyde Park street. The kitchen was fully renovated in 2022, the original oak floors were refinished, and a screened porch overlooks a large fenced backyard.',
    status: 'active',
    photos: [PHOTO(P.house1), PHOTO(P.apt3), PHOTO(P.apt4)],
    showing_instructions:
      'Lockbox on the front gate. Code is shared by the agent at confirmation. Please remove shoes.',
  },
  {
    address: '1180 Rainey Street #1204',
    neighborhood: 'Downtown',
    city: 'Austin',
    price: 675_000,
    listing_type: 'sale',
    property_type: 'condo',
    beds: 2,
    baths: 2,
    sqft: 1120,
    lot_size: null,
    year_built: 2019,
    hoa_fees: 780,
    parking: '1 assigned garage space',
    pet_policy: 'Dogs and cats allowed, 2 pet maximum, 50 lb limit',
    amenities: ['Rooftop pool', 'Concierge', 'Gym', 'Floor-to-ceiling windows', 'Lake views'],
    description:
      'A 12th-floor corner condo with sweeping views of Lady Bird Lake and the skyline. Open plan living, quartz counters, and a large balcony. Walk to restaurants and the hike-and-bike trail.',
    status: 'active',
    photos: [PHOTO(P.bld), PHOTO(P.apt1), PHOTO(P.apt2)],
    showing_instructions:
      'Check in with the concierge. Guest parking is validated in the visitor garage.',
  },
  {
    address: '903 Barton Springs Road',
    neighborhood: 'Zilker',
    city: 'Austin',
    price: 1_895_000,
    listing_type: 'sale',
    property_type: 'house',
    beds: 5,
    baths: 4,
    sqft: 3900,
    lot_size: 9500,
    year_built: 2021,
    hoa_fees: null,
    parking: '3-car attached garage',
    pet_policy: null,
    amenities: ['Pool', 'Chef kitchen', 'Smart home system', 'Outdoor kitchen', 'Solar panels'],
    description:
      'Modern new-build two blocks from Zilker Park. Open concept main floor, a primary suite with a spa bath, a detached guest studio, and a saltwater pool.',
    status: 'active',
    photos: [PHOTO(P.house3), PHOTO(P.house5), PHOTO(P.house7)],
    showing_instructions:
      'Occupied by sellers on weekends. Please schedule weekdays or Saturday mornings.',
  },
  {
    address: '27 Cedar Lane',
    neighborhood: 'Mueller',
    city: 'Austin',
    price: 749_000,
    listing_type: 'sale',
    property_type: 'townhouse',
    beds: 3,
    baths: 2.5,
    sqft: 1860,
    lot_size: 2100,
    year_built: 2016,
    hoa_fees: 135,
    parking: '2-car attached garage',
    pet_policy: 'Pets welcome',
    amenities: ['Walkable to parks', 'Open floor plan', 'Rooftop deck', 'EV charger'],
    description:
      'Light-filled Mueller townhouse a short walk from the lake park and the farmers market. Three floors, a rooftop deck, and an attached two-car garage with an EV charger.',
    status: 'active',
    photos: [PHOTO(P.house4), PHOTO(P.apt4), PHOTO(P.apt3)],
    showing_instructions: 'Lockbox on the garage door.',
  },
  {
    address: '515 South Congress Avenue #8',
    neighborhood: 'South Congress',
    city: 'Austin',
    price: 489_000,
    listing_type: 'sale',
    property_type: 'condo',
    beds: 1,
    baths: 1,
    sqft: 740,
    lot_size: null,
    year_built: 2008,
    hoa_fees: 410,
    parking: 'Covered carport',
    pet_policy: 'Cats only',
    amenities: ['Walk to SoCo shops', 'Updated bathroom', 'Courtyard pool'],
    description:
      'Charming one-bedroom steps from South Congress restaurants and shops. Updated bath, polished concrete floors, and a quiet courtyard setting.',
    status: 'active',
    photos: [PHOTO(P.apt2), PHOTO(P.apt1), PHOTO(P.apt4)],
    showing_instructions: 'Buzz unit 8 at the courtyard gate.',
  },
  {
    address: '88 Chicon Street',
    neighborhood: 'East Austin',
    city: 'Austin',
    price: 825_000,
    listing_type: 'sale',
    property_type: 'house',
    beds: 3,
    baths: 2,
    sqft: 1740,
    lot_size: 5400,
    year_built: 1952,
    hoa_fees: null,
    parking: 'Driveway, 2 cars',
    pet_policy: null,
    amenities: [
      'Accessory dwelling unit',
      'New roof (2023)',
      'Fenced yard',
      'Edison-style lighting',
    ],
    description:
      'East Austin 1950s home with a separate 400 sq ft accessory dwelling unit in back, perfect for guests or rental income. New roof in 2023 and a fully fenced yard.',
    status: 'active',
    photos: [PHOTO(P.house2), PHOTO(P.apt3), PHOTO(P.apt4)],
    showing_instructions: 'Dog on premises, please call before entering.',
  },
  {
    address: '2204 Windsor Road',
    neighborhood: 'Tarrytown',
    city: 'Austin',
    price: 2_450_000,
    listing_type: 'sale',
    property_type: 'house',
    beds: 5,
    baths: 5,
    sqft: 4650,
    lot_size: 14000,
    year_built: 2005,
    hoa_fees: null,
    parking: '3-car garage',
    pet_policy: null,
    amenities: ['Wine cellar', 'Pool and spa', 'Home theater', 'Guest suite', 'Gated entry'],
    description:
      'A stately Tarrytown residence on a double lot with a resort-style backyard, a home theater, and a main-floor primary suite. Gated entry and mature live oaks.',
    status: 'pending',
    photos: [PHOTO(P.house6), PHOTO(P.house5), PHOTO(P.house7)],
    showing_instructions: 'Under contract. No new showings.',
  },
  {
    address: '311 Bouldin Creek Drive #3',
    neighborhood: 'Bouldin Creek',
    city: 'Austin',
    price: 2_850,
    listing_type: 'rent',
    property_type: 'apartment',
    beds: 1,
    baths: 1,
    sqft: 690,
    lot_size: null,
    year_built: 2014,
    hoa_fees: null,
    parking: '1 reserved space',
    pet_policy: 'Cats and small dogs under 25 lb, $300 deposit',
    amenities: ['In-unit washer and dryer', 'Balcony', 'Bike storage', 'Stainless appliances'],
    description:
      'Bright one-bedroom rental in Bouldin Creek with an in-unit washer and dryer, a private balcony, and a quick bike ride to downtown. 12-month lease, available next month.',
    status: 'active',
    photos: [PHOTO(P.apt1), PHOTO(P.apt2), PHOTO(P.apt3)],
    showing_instructions: 'Tenant in place; 24-hour notice given by agent.',
  },
  {
    address: '1600 Travis Heights Boulevard',
    neighborhood: 'Travis Heights',
    city: 'Austin',
    price: 1_075_000,
    listing_type: 'sale',
    property_type: 'house',
    beds: 3,
    baths: 2,
    sqft: 2200,
    lot_size: 8100,
    year_built: 1947,
    hoa_fees: null,
    parking: 'Carport and driveway',
    pet_policy: null,
    amenities: ['Mid-century design', 'Sunroom', 'Updated electrical', 'Walk to Lady Bird Lake'],
    description:
      'Mid-century Travis Heights gem with walls of glass, a bright sunroom, and a landscaped lot. Updated electrical and plumbing; a short walk to the lake trail.',
    status: 'active',
    photos: [PHOTO(P.house6), PHOTO(P.apt4), PHOTO(P.apt3)],
    showing_instructions: 'Lockbox at the side gate.',
  },
  {
    address: '740 West 6th Street #2301',
    neighborhood: 'Clarksville',
    city: 'Austin',
    price: 4_200,
    listing_type: 'rent',
    property_type: 'apartment',
    beds: 2,
    baths: 2,
    sqft: 1240,
    lot_size: null,
    year_built: 2022,
    hoa_fees: null,
    parking: '2 garage spaces included',
    pet_policy: 'Pets allowed with a $500 deposit',
    amenities: ['Skyline views', 'Pool deck', 'Gym', '24-hour concierge', 'Package lockers'],
    description:
      'Luxury two-bedroom on the 23rd floor with skyline views, a gourmet kitchen, and resort-style amenities. 12 or 24-month leases available.',
    status: 'active',
    photos: [PHOTO(P.bld), PHOTO(P.apt2), PHOTO(P.apt1)],
    showing_instructions: 'Check in at the leasing office on the 1st floor.',
  },
  {
    address: '19 Pecan Court',
    neighborhood: 'Cherrywood',
    city: 'Austin',
    price: 615_000,
    listing_type: 'sale',
    property_type: 'house',
    beds: 2,
    baths: 1,
    sqft: 1180,
    lot_size: 6300,
    year_built: 1949,
    hoa_fees: null,
    parking: 'Driveway',
    pet_policy: null,
    amenities: ['Original character', 'Large lot', 'Detached studio', 'Fruit trees'],
    description:
      'Sweet Cherrywood cottage with room to grow: a detached studio, citrus and fruit trees, and a large lot. A great project or starter home.',
    status: 'active',
    photos: [PHOTO(P.house1), PHOTO(P.apt3), PHOTO(P.apt4)],
    showing_instructions: 'Lockbox on the front door.',
  },
  {
    address: '455 Congress Avenue #508',
    neighborhood: 'Downtown',
    city: 'Austin',
    price: 359_000,
    listing_type: 'sale',
    property_type: 'condo',
    beds: 0,
    baths: 1,
    sqft: 520,
    lot_size: null,
    year_built: 2012,
    hoa_fees: 520,
    parking: 'Garage space for purchase',
    pet_policy: 'Dogs under 40 lb allowed',
    amenities: ['Studio layout', 'Walk to everything', 'Gym', 'Rooftop lounge'],
    description:
      'Efficient downtown studio on Congress Avenue. Perfect as a pied-à-terre or an investment. Rooftop lounge and a fitness center in the building.',
    status: 'sold',
    photos: [PHOTO(P.apt1), PHOTO(P.apt2), PHOTO(P.bld)],
    showing_instructions: 'Sold.',
  },
];

const FIRST = [
  'Maya',
  'Daniel',
  'Priya',
  'Marcus',
  'Sofia',
  'Ethan',
  'Aisha',
  'Lucas',
  'Hannah',
  'Omar',
  'Chloe',
  'Victor',
  'Grace',
  'Noah',
  'Elena',
];
const LAST = [
  'Patel',
  'Reyes',
  'Nguyen',
  'Brooks',
  'Rossi',
  'Kim',
  'Hassan',
  'Walker',
  'Cohen',
  'Silva',
  'Murphy',
  'Ivanov',
  'Lopez',
  'Shaw',
  'Duarte',
];

export function buildSeed(now: Date = new Date(), orgId: string = DEMO_ORG_ID): SeedData {
  const r = rng(20260101);
  const pick = <T>(a: T[]): T => a[Math.floor(r() * a.length)]!;
  const tz = 'America/Chicago';
  const nowDt = DateTime.fromJSDate(now, { zone: tz });

  const organization: Organization = {
    id: orgId,
    name: 'Maple & Co. Realty',
    timezone: tz,
    business_hours: HOURS,
    plan: 'pro',
    estimated_deal_value: 12_500,
    conversion_rate: 0.04,
    monthly_minute_cap: 300,
    cap_fallback: 'forward',
    data_retention_days: 365,
    owner_phone: '+15125550142',
    owner_email: 'jordan@maplecorealty.example',
    onboarding_step: 4,
    created_at: nowDt.minus({ days: 45 }).toUTC().toISO()!,
  };
  const phone: PhoneNumber = {
    id: '00000000-0000-4000-8000-0000000000a1',
    organization_id: orgId,
    e164: DEMO_PHONE,
    twilio_sid: 'PNdemo0000000000000000000000000001',
    forward_to_number: '+15125550142',
  };
  const config: AssistantConfig = {
    organization_id: orgId,
    greeting: 'Thanks for calling {{org_name}}.',
    ai_disclosure_text: "I'm an AI assistant helping the team at {{org_name}}.",
    recording_enabled: true,
    recording_notice_text: 'This call may be recorded so the agent can follow up.',
    voice: 'marin',
    tone: 'warm, relaxed and professional',
    qualification_questions: [
      'Are you working with another agent right now?',
      'Are you already pre-approved for a mortgage?',
    ],
    faqs: [
      {
        question: 'What areas do you serve?',
        answer:
          'Maple & Co. Realty serves Austin and the surrounding neighborhoods, including Hyde Park, Zilker, Mueller, East Austin and Downtown.',
      },
      {
        question: 'Do you charge buyers a fee?',
        answer:
          "Please ask Jordan about commission and fees directly. I can't quote those, but I can have Jordan call you.",
      },
    ],
    business_hours_behavior: 'full',
    transfer_rules: {
      allow_transfer: true,
      transfer_during_hours_only: true,
      hot_lead_transfer: false,
    },
    showing_duration_minutes: 30,
    buffer_minutes: 15,
    min_notice_hours: 2,
    after_hours_behavior: 'ai_full',
    updated_at: now.toISOString(),
  };

  const mkId = (prefix: string, n: number) =>
    `00000000-0000-4000-8000-${prefix}${String(n).padStart(11, '0')}`;
  const listings: Listing[] = LISTING_DATA.map((l, i) => ({
    ...l,
    id: mkId('1', i + 1),
    organization_id: orgId,
    created_at: nowDt
      .minus({ days: 40 - i })
      .toUTC()
      .toISO()!,
    updated_at: nowDt.minus({ days: 10 }).toUTC().toISO()!,
  }));
  // Mock-mode embeddings (re-embedded with the real model when OPENAI_API_KEY is set).
  for (const l of listings) l.embedding = hashEmbedding(listingEmbeddingText(l));

  // ───────────── Leads (15, all stages)
  const stagePlan: Stage[] = [
    'new',
    'new',
    'new',
    'qualified',
    'qualified',
    'qualified',
    'showing_booked',
    'showing_booked',
    'showing_booked',
    'showing_done',
    'showing_done',
    'negotiating',
    'negotiating',
    'won',
    'lost',
  ];
  const activeListings = listings.filter((l) => l.status === 'active');
  const leads: Lead[] = stagePlan.map((stage, i) => {
    const first = FIRST[i]!;
    const last = LAST[i]!;
    const intent = i % 5 === 4 ? 'rent' : i % 7 === 6 ? 'sell' : 'buy';
    const target =
      intent === 'rent'
        ? listings.find((l) => l.listing_type === 'rent')!
        : pick(activeListings.filter((l) => l.listing_type === 'sale'));
    const budgetMax =
      intent === 'rent'
        ? 3500 + Math.round(r() * 8) * 100
        : Math.round((target.price * (0.95 + r() * 0.2)) / 10000) * 10000;
    const hot = ['showing_booked', 'showing_done', 'negotiating', 'won'].includes(stage);
    return {
      id: mkId('2', i + 1),
      organization_id: orgId,
      name: first + ' ' + last,
      phone: `+1512555${String(1000 + i * 37).slice(0, 4)}`,
      email: `${first.toLowerCase()}.${last.toLowerCase()}@example.com`,
      intent: intent as Lead['intent'],
      budget_min: intent === 'rent' ? 2500 : Math.round((budgetMax * 0.75) / 10000) * 10000,
      budget_max: budgetMax,
      timeline: pick([
        'within 1 month',
        'within 2 months',
        'in about 3 months',
        'by the end of summer',
        'no rush, just exploring',
      ]),
      preferred_areas: [target.neighborhood ?? 'Austin'],
      beds_needed: target.beds ?? 2,
      financing_status:
        intent === 'rent'
          ? 'renting'
          : pick([
              'pre-approved',
              'pre-approved',
              'cash buyer',
              'talking to a lender',
              'not started',
            ]),
      has_agent: false,
      notes: null,
      score:
        stage === 'lost'
          ? 'cold'
          : hot
            ? 'hot'
            : i % 3 === 0
              ? 'warm'
              : stage === 'new'
                ? 'cold'
                : 'warm',
      score_reason: hot
        ? 'Booked a showing and has a clear timeline'
        : stage === 'lost'
          ? 'Went with another agent'
          : 'Interested but timing is flexible',
      stage,
      source: 'phone',
      assigned_listing_ids: [target.id],
      is_spam: false,
      created_at: nowDt
        .minus({ days: 29 - i * 2 })
        .toUTC()
        .toISO()!,
      updated_at: nowDt
        .minus({ days: Math.max(0, 14 - i) })
        .toUTC()
        .toISO()!,
    };
  });

  // ───────────── Calls (30 across the last 30 days)
  const calls: Call[] = [];
  const rates = { telephonyPerMin: 0.0085, voicePerMin: 0.1, analysisPerCall: 0.01 };
  const turnsFor = (
    kind: string,
    lead: Lead | null,
    l: Listing,
    speakerName: string,
  ): {
    turns: [TranscriptTurn['role'], string][];
    summary: string;
    outcome: Call['outcome'];
    sentiment: Call['sentiment'];
  } => {
    const addr = spokenAddress(l.address);
    const price = spokenPrice(l.price, l.listing_type);
    const open = `Thanks for calling Maple & Co. Realty. I'm an AI assistant helping the team. This call may be recorded so the agent can follow up. How can I help you today?`;
    const bedsTxt = l.beds === 0 ? 'studio' : `${l.beds} bedroom`;
    switch (kind) {
      case 'showing':
        return {
          turns: [
            ['assistant', open],
            ['caller', `Hi, I saw the listing on ${l.address} and I'd love to learn more.`],
            [
              'assistant',
              `Sure, happy to help. That's the ${bedsTxt} in ${l.neighborhood}, listed at ${price}. What caught your eye about it?`,
            ],
            [
              'caller',
              `The neighbourhood mostly. My name's ${speakerName}. We're hoping to move ${lead?.timeline ?? 'within two months'}.`,
            ],
            [
              'assistant',
              `Nice to meet you, ${speakerName.split(' ')[0]}. And roughly what budget are you working with?`,
            ],
            [
              'caller',
              `Up to ${lead?.budget_max ? (lead.budget_max >= 100000 ? Math.round(lead.budget_max / 1000) + ' thousand' : lead.budget_max + ' a month') : 'around the asking price'}. We're already pre-approved.`,
            ],
            [
              'assistant',
              `Got it, that's helpful. Would you like to see it in person? I can look at the agent's calendar.`,
            ],
            ['caller', 'Yes, that would be great.'],
            ['assistant', 'I have tomorrow at ten thirty, or Thursday at two. Which works better?'],
            ['caller', 'Thursday at two works.'],
            [
              'assistant',
              `Perfect. You're booked for Thursday at two at ${addr}. I'll text you the confirmation now. Anything else?`,
            ],
            ['caller', "No, that's everything. Thanks!"],
            ['assistant', 'Wonderful. Talk soon, take care!'],
          ],
          summary: `${speakerName} called about ${l.address} in ${l.neighborhood} and said they are pre-approved and hoping to move ${lead?.timeline ?? 'soon'}. The assistant answered questions from the listing data and booked a showing. The agent has been sent the confirmation and should prepare the showing.`,
          outcome: 'showing_booked',
          sentiment: 'positive',
        };
      case 'info':
        return {
          turns: [
            ['assistant', open],
            ['caller', `Hey, quick question about ${l.address}. What are the HOA fees there?`],
            [
              'assistant',
              l.hoa_fees != null
                ? `Let me check. The HOA on that one is ${l.hoa_fees} dollars a month.`
                : `I don't see an HOA listed for that property, so I can't say for sure. Let me note that and have the agent confirm.`,
            ],
            ['caller', 'And do you know what the property taxes run?'],
            [
              'assistant',
              "I don't have the tax figure in the listing details, so I don't want to guess. I'll pass that to the agent and they'll follow up. Can I get your name and number?",
            ],
            ['caller', `Sure, ${speakerName}.`],
            [
              'assistant',
              `Thanks ${speakerName.split(' ')[0]}. The agent will get back to you with the tax numbers. Anything else I can help with?`,
            ],
            ['caller', "Nope, that's all."],
            ['assistant', 'Great, have a good one.'],
          ],
          summary: `${speakerName} asked about the HOA fees and property taxes for ${l.address}. The assistant shared the HOA data from the listing and logged the tax question as an open question. The agent should call back with the property tax estimate.`,
          outcome: 'callback_needed',
          sentiment: 'neutral',
        };
      case 'rental':
        return {
          turns: [
            ['assistant', open],
            ['caller', `Hi, I'm looking for a one or two bedroom rental, and I have a small dog.`],
            [
              'assistant',
              `Got it. I have two rentals that could work. One is in Bouldin Creek at two thousand eight hundred fifty dollars a month, and cats and small dogs under twenty-five pounds are fine. Want details?`,
            ],
            ['caller', `How much is the pet deposit there?`],
            ['assistant', `Three hundred dollars. Would you like to see it?`],
            [
              'caller',
              `Maybe later. I'm ${speakerName}, and I'm moving in about a month. Can the agent call me?`,
            ],
            [
              'assistant',
              `Absolutely, ${speakerName.split(' ')[0]}. I've noted that. They'll call you back today.`,
            ],
          ],
          summary: `${speakerName} is looking for a one or two bedroom rental with a small dog and plans to move in about a month. The assistant described the Bouldin Creek rental and its pet policy. The caller asked for a callback instead of a showing.`,
          outcome: 'callback_needed',
          sentiment: 'positive',
        };
      case 'seller':
        return {
          turns: [
            ['assistant', open],
            [
              'caller',
              `I'm thinking about selling my house in ${l.neighborhood}. Can someone tell me what it's worth?`,
            ],
            [
              'assistant',
              `I can't give a valuation, but the agent can walk you through a market analysis. Could I get your name and address?`,
            ],
            ['caller', `${speakerName}, and it's on Oak Hollow Drive.`],
            ['assistant', `Thanks ${speakerName.split(' ')[0]}. And when are you hoping to list?`],
            ['caller', 'Probably in the spring.'],
            [
              'assistant',
              `Perfect. I've passed that along and the agent will call you to set up a time. Anything else?`,
            ],
            ['caller', 'No, thank you.'],
          ],
          summary: `${speakerName} wants to sell a home in ${l.neighborhood} and plans to list in the spring. The assistant explained that valuations come from the agent and collected contact details. The agent should call to schedule a listing consultation.`,
          outcome: 'callback_needed',
          sentiment: 'positive',
        };
      case 'transfer':
        return {
          turns: [
            ['assistant', open],
            [
              'caller',
              `Can I just talk to a real person? I want to make an offer on ${l.address}.`,
            ],
            ['assistant', `Of course. One moment while I connect you to the agent.`],
          ],
          summary: `${speakerName} wanted to speak with the agent about making an offer on ${l.address}. The assistant transferred the call to the agent during business hours. No further qualification was needed.`,
          outcome: 'transferred',
          sentiment: 'neutral',
        };
      case 'afterhours':
        return {
          turns: [
            ['assistant', open],
            [
              'caller',
              `Hi, I know it's late. I saw ${l.address} online and wanted to see it this weekend.`,
            ],
            [
              'assistant',
              `No problem at all, I'm available around the clock. I have Saturday at ten thirty or eleven. Which would you prefer?`,
            ],
            ['caller', 'Ten thirty works. Name is ' + speakerName + '.'],
            [
              'assistant',
              `Great, ${speakerName.split(' ')[0]}. You're booked for Saturday at ten thirty at ${addr}. I'll text you the details.`,
            ],
            ['caller', 'Perfect, thank you so much.'],
          ],
          summary: `${speakerName} called after hours wanting to see ${l.address} this weekend. The assistant offered open Saturday slots and booked a showing. The agent received an alert and the booking is on the calendar.`,
          outcome: 'showing_booked',
          sentiment: 'positive',
        };
      case 'spam':
        return {
          turns: [
            ['assistant', open],
            ['caller', 'This is an important message about your car warranty.'],
            ['assistant', "I'm sorry, I think you have the wrong number. Goodbye."],
          ],
          summary:
            'Automated solicitation call about a vehicle warranty. The assistant ended the call politely. No lead was created.',
          outcome: 'abandoned',
          sentiment: 'neutral',
        };
      case 'language':
        return {
          turns: [
            ['assistant', open],
            ['caller', 'Hola, ¿habla español?'],
            [
              'assistant',
              "I'm sorry, I can only help in English for now. I've noted a callback request so the agent can reach out. Could I get your name?",
            ],
            ['caller', `${speakerName}.`],
            ['assistant', 'Thank you, someone will call you back. Goodbye!'],
          ],
          summary: `${speakerName} called and asked for Spanish support. The assistant explained English-only support and logged a callback request. The agent should return the call, ideally in Spanish.`,
          outcome: 'callback_needed',
          sentiment: 'neutral',
        };
      default:
        return {
          turns: [
            ['assistant', open],
            ['caller', `Hi, is ${l.address} still available?`],
            [
              'assistant',
              `Yes, it's active and listed at ${price}. Would you like details or a showing?`,
            ],
            ['caller', 'Let me think about it and call back.'],
            ['assistant', 'No problem, have a great day.'],
          ],
          summary: `${speakerName} asked if ${l.address} was still available and decided to think it over. The assistant confirmed the listing is active and offered a showing. No follow-up was requested.`,
          outcome: 'info_provided',
          sentiment: 'neutral',
        };
    }
  };

  const kinds = [
    'showing',
    'info',
    'showing',
    'rental',
    'showing',
    'seller',
    'info',
    'afterhours',
    'showing',
    'transfer',
    'info',
    'showing',
    'spam',
    'rental',
    'showing',
    'afterhours',
    'info',
    'language',
    'showing',
    'default',
    'seller',
    'showing',
    'afterhours',
    'info',
    'showing',
    'default',
    'transfer',
    'afterhours',
    'showing',
    'info',
  ];
  kinds.forEach((kind, i) => {
    const daysAgo = Math.floor((i / kinds.length) * 29) + (i % 3 === 0 ? 0 : 0);
    const lead = ['spam', 'language'].includes(kind) ? null : leads[i % leads.length]!;
    const baseListing =
      kind === 'rental'
        ? listings.find((l) => l.listing_type === 'rent')!
        : lead?.assigned_listing_ids[0]
          ? listings.find((l) => l.id === lead.assigned_listing_ids[0])!
          : pick(activeListings);
    const afterHoursKind = kind === 'afterhours';
    const hour = afterHoursKind ? pick([19, 20, 21, 22, 7]) : pick([9, 10, 11, 13, 14, 15, 16, 17]);
    let started = nowDt
      .minus({ days: daysAgo })
      .set({ hour, minute: Math.floor(r() * 60), second: Math.floor(r() * 60) });
    if (started > nowDt) started = started.minus({ days: 1 });
    const name = lead?.name ?? `${pick(FIRST)} ${pick(LAST)}`;
    const t = turnsFor(kind, lead, baseListing, name);
    // timestamps
    let clock = 1200;
    const transcript: TranscriptTurn[] = t.turns.map(([role, text]) => {
      const turn = { role, text, t: clock };
      clock += Math.round((text.length / 15) * 1000) + 700 + Math.round(r() * 900);
      return turn;
    });
    const duration = Math.max(
      25,
      Math.round(clock / 1000) + (kind === 'spam' ? 0 : Math.round(r() * 40)),
    );
    const ahours = !isWithinBusinessHours(HOURS, tz, started.toJSDate());
    const unavailable = ahours || r() < 0.55;
    const cost = estimateCost(duration, rates, { aiHandled: true });
    calls.push({
      id: mkId('3', i + 1),
      organization_id: orgId,
      lead_id: lead?.id ?? null,
      twilio_call_sid: `CAdemo${String(i + 1).padStart(28, '0')}`,
      openai_session_id: `live_demo_${i + 1}`,
      from_number: lead?.phone ?? `+1737555${String(2000 + i * 13).slice(0, 4)}`,
      to_number: DEMO_PHONE,
      started_at: started.toUTC().toISO()!,
      ended_at: started.plus({ seconds: duration }).toUTC().toISO()!,
      duration_seconds: duration,
      status: 'completed',
      recording_url: `mock://recording/${i + 1}`,
      voicemail_url: null,
      transcript,
      summary: t.summary,
      extracted_data: {
        prompt_version: 'receptionist.v1',
        lead: lead
          ? {
              name: lead.name,
              intent: lead.intent,
              budget_max: lead.budget_max,
              timeline: lead.timeline,
            }
          : {},
        open_questions: kind === 'info' ? ['What are the annual property taxes?'] : [],
      },
      sentiment: t.sentiment,
      outcome: t.outcome,
      after_hours: ahours,
      agent_unavailable: unavailable,
      is_spam: kind === 'spam',
      postcall_status: 'done',
      estimated_cost: cost.total,
      created_at: started.toUTC().toISO()!,
    });
  });
  calls.sort((a, b) => b.started_at.localeCompare(a.started_at));

  // ───────────── Showings (8)
  const showingPlan: {
    lead: number;
    dayOffset: number;
    hour: number;
    status: Showing['status'];
  }[] = [
    { lead: 9, dayOffset: -9, hour: 11, status: 'completed' },
    { lead: 10, dayOffset: -6, hour: 14, status: 'completed' },
    { lead: 11, dayOffset: -4, hour: 10, status: 'completed' },
    { lead: 12, dayOffset: -3, hour: 16, status: 'no_show' },
    { lead: 6, dayOffset: 0, hour: 15, status: 'scheduled' },
    { lead: 7, dayOffset: 1, hour: 10, status: 'scheduled' },
    { lead: 8, dayOffset: 2, hour: 14, status: 'scheduled' },
    { lead: 3, dayOffset: -1, hour: 13, status: 'cancelled' },
  ];
  const showings: Showing[] = showingPlan.map((s, i) => {
    const lead = leads[s.lead]!;
    const listing =
      listings.find((l) => l.id === lead.assigned_listing_ids[0]) ?? activeListings[0]!;
    let start = nowDt
      .plus({ days: s.dayOffset })
      .set({ hour: s.hour, minute: 0, second: 0, millisecond: 0 });
    if (start.weekday === 7) start = start.plus({ days: 1 });
    if (s.dayOffset === 0 && start <= nowDt) start = nowDt.plus({ hours: 3 }).startOf('hour');
    return {
      id: mkId('4', i + 1),
      organization_id: orgId,
      lead_id: lead.id,
      listing_id: listing.id,
      call_id: calls.find((c) => c.lead_id === lead.id)?.id ?? null,
      starts_at: start.toUTC().toISO()!,
      ends_at: start.plus({ minutes: 30 }).toUTC().toISO()!,
      google_event_id: `mock_seed_${i + 1}`,
      status: s.status,
      idempotency_key: `seed-${i + 1}`,
      reminder_sent_at: null,
      created_at: start.minus({ days: 2 }).toUTC().toISO()!,
    };
  });

  const notifications: NotificationRow[] = calls.slice(0, 6).map((c, i) => ({
    id: mkId('5', i + 1),
    organization_id: orgId,
    kind: 'call_summary',
    channel: 'in_app',
    recipient: null,
    subject: `New call: ${leads.find((l) => l.id === c.lead_id)?.name ?? c.from_number}`,
    body: c.summary ?? '',
    status: 'sent',
    related_call_id: c.id,
    read_at: i > 2 ? c.started_at : null,
    created_at: c.ended_at ?? c.started_at,
  }));

  const monthCalls = calls.filter((c) => c.started_at.slice(0, 7) === monthStart(now).slice(0, 7));
  const usage: UsageMonthly = {
    organization_id: orgId,
    month: monthStart(now),
    seconds_used: monthCalls.reduce((a, c) => a + c.duration_seconds, 0) + 150 * 60,
    calls_count: monthCalls.length,
    cost_estimate: monthCalls.reduce((a, c) => a + (c.estimated_cost ?? 0), 0),
    warned_80: false,
    cap_hit: false,
  };

  return { organization, phone, config, listings, leads, calls, showings, notifications, usage };
}

/** Insert a SeedData bundle into any DataStore (memory mode, or Supabase via the seed script). */
export async function applySeed(store: DataStore, seed: SeedData): Promise<void> {
  await store.upsert('organizations', seed.organization, ['id']);
  await store.upsert('phone_numbers', seed.phone, ['id']);
  await store.upsert('assistant_configs', seed.config, ['organization_id']);
  for (const l of seed.listings) await store.upsert('listings', l, ['id']);
  for (const l of seed.leads) await store.upsert('leads', l, ['id']);
  for (const c of seed.calls) await store.upsert('calls', c, ['id']);
  for (const s of seed.showings) await store.upsert('showings', s, ['id']);
  for (const n of seed.notifications) await store.upsert('notifications', n, ['id']);
  await store.upsert('usage_monthly', seed.usage, ['organization_id', 'month']);
}

/** Two small extra client organizations so the agency-admin switcher has something to switch between in demo mode. */
export function buildLiteOrgs(now: Date = new Date()): SeedData[] {
  const defs = [
    {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Harbor Lane Homes',
      tz: 'America/New_York',
      phone: '+16175550110',
      n: 2,
      used: 212,
    },
    {
      id: '00000000-0000-4000-8000-000000000003',
      name: 'Sutton Properties',
      tz: 'America/Los_Angeles',
      phone: '+13105550120',
      n: 3,
      used: 287,
    },
  ];
  return defs.map((d) => {
    const base = buildSeed(now, d.id);
    const idMap = (id: string) =>
      id.replace(/^00000000-0000-4000-8000-/, `0000000${d.n}-0000-4000-8000-`);
    const listings = base.listings
      .slice(0, 4)
      .map((l, i) => ({
        ...l,
        id: idMap(l.id),
        organization_id: d.id,
        address: ['118 Harbor Street', '9 Lantern Way', '430 Orchard Avenue #2', '77 Birch Hollow'][
          i
        ]!,
        city: d.tz.includes('Los') ? 'Santa Monica' : 'Boston',
        neighborhood: ['Seaport', 'Back Bay', 'Beacon Hill', 'Jamaica Plain'][i]!,
        status: 'active' as const,
      }));
    return {
      ...base,
      organization: {
        ...base.organization,
        id: d.id,
        name: d.name,
        timezone: d.tz,
        monthly_minute_cap: d.n === 3 ? 300 : 250,
      },
      phone: { ...base.phone, id: idMap(base.phone.id), organization_id: d.id, e164: d.phone },
      config: { ...base.config, organization_id: d.id },
      listings,
      leads: [],
      calls: [],
      showings: [],
      notifications: [],
      usage: {
        ...base.usage,
        organization_id: d.id,
        seconds_used: d.used * 60,
        calls_count: 38 + d.n * 7,
        cost_estimate: d.used * 0.11,
      },
    };
  });
}
