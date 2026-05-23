/* eslint-disable @typescript-eslint/no-require-imports */
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto('https://www.linkedin.com/login');
  
  const locators = [
    { name: 'button[type="submit"].last()', loc: page.locator('button[type="submit"]').last() },
    { name: 'getByRole("button", { name: /sign in/i })', loc: page.getByRole('button', { name: /sign in/i }).first() },
    { name: 'form button.last()', loc: page.locator('form button').last() },
    { name: 'input[type="submit"].last()', loc: page.locator('input[type="submit"]').last() }
  ];
  
  for (const {name, loc} of locators) {
    try {
      const isVisible = await loc.isVisible({timeout: 1000});
      console.log(`${name}: ${isVisible}`);
    } catch (err) {
      console.log(`${name}: error ${err.message}`);
    }
  }
  
  await browser.close();
  console.log('Done');
})();
