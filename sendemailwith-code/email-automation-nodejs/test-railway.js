const { chromium } = require('playwright');

(async () => {
  console.log('Launching browser to test Railway app...');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  
  console.log('Navigating to https://linkedin-job-applier-production.up.railway.app/ ...');
  await page.goto('https://linkedin-job-applier-production.up.railway.app/', { waitUntil: 'networkidle' });
  
  console.log('Page loaded. Checking for run buttons...');
  const text = await page.textContent('body');
  
  if (text.includes('RocketFlow') || text.includes('Pipeline')) {
    console.log('Dashboard is visible!');
    
    // Attempt to start a fresh run
    // Since UI might have "Fresh Run" button
    console.log('Looking for Fresh Run or Start button...');
    try {
        await page.click('text="Fresh Run"', { timeout: 3000 });
        console.log('Clicked "Fresh Run"!');
    } catch(e) {
        try {
            await page.click('button:has-text("Start")', { timeout: 3000 });
            console.log('Clicked "Start"!');
        } catch(e) {
            console.log('Could not find start buttons.');
        }
    }
  } else {
    console.log('Could not load dashboard fully.');
  }

  await page.waitForTimeout(5000); // Wait for API calls to kick in
  console.log('Test completed. Closing browser...');
  await browser.close();
})();
