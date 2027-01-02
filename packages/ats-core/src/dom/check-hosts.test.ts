import { describe, expect, it } from 'vitest';
import { checkVendorOfUrl } from './check-hosts.js';

describe('where the known bot checks load from (ADR-0034)', () => {
  it.each([
    ['https://www.google.com/recaptcha/api.js?render=abc', 'recaptcha'],
    ['https://www.google.com/recaptcha/enterprise.js', 'recaptcha'],
    ['https://www.gstatic.com/recaptcha/releases/x/recaptcha__en.js', 'recaptcha'],
    ['https://www.recaptcha.net/recaptcha/api.js', 'recaptcha'],
    ['https://recaptcha.net/anything', 'recaptcha'],
    ['https://js.hcaptcha.com/1/api.js', 'hcaptcha'],
    ['https://newassets.hcaptcha.com/c/x/hsw.js', 'hcaptcha'],
    ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'turnstile'],
    ['https://client-api.arkoselabs.com/v2/api.js', 'captcha'],
    ['https://api.funcaptcha.com/fc/api/', 'captcha'],
    ['https://static.geetest.com/v4/gt4.js', 'captcha'],
    ['HTTPS://WWW.GOOGLE.COM./recaptcha/api.js', 'recaptcha'],
    // Any other host with `captcha` in its name, as the page detector does for frames.
    ['https://nothcaptcha.com/1/api.js', 'captcha'],
    ['https://hcaptcha.com.evil.example/1/api.js', 'captcha'],
    ['https://cdn.friendlycaptcha.com/v1/widget.js', 'captcha'],
  ])('%s is a request to %s', (url, vendor) => {
    expect(checkVendorOfUrl(url)).toBe(vendor);
  });

  it.each([
    'https://www.google.com/maps/embed',
    'https://fonts.gstatic.com/s/inter/v1/x.woff2',
    'https://www.gstatic.com/charts/loader.js',
    'https://boards.greenhouse.io/acme/jobs/1',
    'https://hcapcha.com.evil.example/1/api.js',
    'https://cloudflare.com/turnstile',
    'data:text/html,recaptcha',
    'not a url',
    '',
  ])('%s is not', (url) => {
    expect(checkVendorOfUrl(url)).toBeNull();
  });
});
