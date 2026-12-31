/** T-968 section 4: a job's places in the register's codes, strict when the place is not exact. */
import { describe, expect, it } from 'vitest';
import { evaluateQuestion, registerPlaces, type JobPlace } from '../employer/index.js';

const at = (region: string | null, country = 'US', lat = 0, lon = 0): JobPlace => ({
  region,
  country,
  lat,
  lon,
});
const onsite = (...places: JobPlace[]) =>
  registerPlaces({ places, remotePolicy: 'onsite', remoteCountries: [] });
const remote = (remoteCountries: string[], ...places: JobPlace[]) =>
  registerPlaces({ places, remotePolicy: 'remote', remoteCountries });

describe('T-968 registerPlaces', () => {
  it('names a state, a country outside the US, and each place once', () => {
    expect(onsite(at('US-TX'), at('US-TX'), at('CA-ON', 'CA'), at(null, 'DE'))).toEqual([
      'US-TX',
      'CA-ON',
      'DE',
    ]);
    expect(onsite()).toEqual([]);
  });

  it('places New York City and its boroughs in the city, and Buffalo in the state', () => {
    expect(onsite(at('US-NY', 'US', 40.71, -74.0))).toEqual(['US-NY-NYC']);
    expect(onsite(at('US-NY', 'US', 40.65, -73.95))).toEqual(['US-NY-NYC']);
    expect(onsite(at('US-NY', 'US', 42.89, -78.88))).toEqual(['US-NY']);
    // Newark is inside the box and in another state.
    expect(onsite(at('US-NJ', 'US', 40.73, -74.17))).toEqual(['US-NJ']);
  });

  it('counts remote US, remote anywhere and a US place with no state as every US place', () => {
    expect(remote(['US'])).toEqual(['US-*']);
    expect(remote([])).toEqual(['US-*']);
    expect(remote(['DE', 'US'], at('US-TX'))).toEqual(['US-TX', 'US-*', 'DE']);
    expect(remote(['DE'])).toEqual(['DE']);
    expect(onsite(at(null))).toEqual(['US-*']);
  });

  it('gives the register what it needs: a background-check question by place', () => {
    const verdict = (places: string[]) =>
      evaluateQuestion({ text: 'ok', intent: 'background_check_consent', places }).verdict;
    expect(verdict(onsite(at('US-TX')))).toBe('flag');
    expect(verdict(onsite(at('US-CA')))).toBe('block');
    expect(verdict(onsite(at('US-NY', 'US', 40.71, -74.0)))).toBe('block');
    expect(verdict(remote([]))).toBe('block');
    expect(verdict(remote(['DE']))).toBe('flag');
  });
});
