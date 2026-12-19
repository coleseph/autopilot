import Stripe from 'stripe';

export const client = (key: string) => new Stripe(key);
