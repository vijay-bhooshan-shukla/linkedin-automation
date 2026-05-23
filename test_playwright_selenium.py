import asyncio
from playwright.async_api import async_playwright
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
import time

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=['--remote-debugging-port=9222'])
        page = await browser.new_page()
        await page.goto('https://example.com')
        print("Playwright on example.com")
        
        # Connect Selenium
        options = Options()
        options.debugger_address = "127.0.0.1:9222"
        driver = webdriver.Chrome(options=options)
        
        print("Selenium connected")
        driver.switch_to.window(driver.window_handles[0])
        driver.get("https://example.org")
        
        # Check Playwright
        try:
            url = page.url
            print(f"Playwright sees: {url}")
            await page.screenshot(path="test.png")
            print("Playwright screenshot success")
        except Exception as e:
            print(f"Playwright error: {e}")
            
        driver.quit()
        await browser.close()

asyncio.run(main())
