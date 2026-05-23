const { chromium } = require('playwright');
const puppeteer = require('puppeteer-core');
const fs = require('fs');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--remote-debugging-port=9222'] });
  const page = await browser.newPage();
  await page.goto('https://example.com');
  console.log('Playwright navigated');

  // Now connect puppeteer
  const browser2 = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222' });
  const pages = await browser2.pages();
  const page2 = pages[0];
  await page2.goto('https://example.org');
  console.log('Puppeteer navigated');

  try {
    const url = page.url();
    console.log('Playwright url:', url);
    await page.screenshot({ path: 'test.png' });
    console.log('Playwright screenshot success');
  } catch (err) {
    console.log('Playwright error:', err.message);
  }

  await browser2.disconnect();
  await browser.close();
})();
