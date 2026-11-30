"""
Cautio Fleet Automation — Browser Manager
Manages a persistent Playwright browser context with session storage.
"""

import os
import asyncio
from playwright.async_api import async_playwright, Browser, BrowserContext, Page
from src.logger import log
from src.config import Config


class BrowserManager:
    """Manages a single Chromium browser with persistent login sessions."""
    
    def __init__(self):
        self._playwright = None
        self._browser: Browser | None = None
        self._context: BrowserContext | None = None
        self._pages: dict[str, Page] = {}
    
    async def launch(self):
        """Launch browser with persistent context (keeps cookies/sessions)."""
        os.makedirs(Config.USER_DATA_DIR, exist_ok=True)
        
        self._playwright = await async_playwright().start()
        
        self._context = await self._playwright.chromium.launch_persistent_context(
            user_data_dir=Config.USER_DATA_DIR,
            headless=Config.HEADLESS,
            slow_mo=Config.SLOW_MO,
            viewport={"width": 1920, "height": 1080},
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-sandbox",
                "--disable-dev-shm-usage",
            ],
            ignore_default_args=["--enable-automation"],
            user_agent=(
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
            ),
        )
        
        self._context.set_default_timeout(Config.ELEM_TIMEOUT)
        self._context.set_default_navigation_timeout(Config.NAV_TIMEOUT)
        
        log.info("🌐 Browser launched with persistent context")
        return self
    
    async def get_page(self, name: str, url: str | None = None) -> Page:
        """Get or create a named tab. Navigates to url if provided."""
        if name in self._pages and not self._pages[name].is_closed():
            page = self._pages[name]
            if url:
                await page.goto(url, wait_until="networkidle")
            return page
        
        page = await self._context.new_page()
        self._pages[name] = page
        
        if url:
            await page.goto(url, wait_until="networkidle")
            log.debug(f"Tab '{name}' navigated to {url}")
        
        return page
    
    async def close_page(self, name: str):
        """Close a named tab."""
        if name in self._pages:
            page = self._pages.pop(name)
            if not page.is_closed():
                await page.close()
    
    async def screenshot(self, page: Page, filename: str) -> str:
        """Take a screenshot and return the file path."""
        os.makedirs(Config.SCREENSHOT_DIR, exist_ok=True)
        path = os.path.join(Config.SCREENSHOT_DIR, filename)
        await page.screenshot(path=path, full_page=False)
        log.debug(f"📸 Screenshot saved: {path}")
        return path
    
    async def wait_and_click(self, page: Page, selector: str, timeout: int = None):
        """Wait for element to be visible and click it."""
        timeout = timeout or Config.ELEM_TIMEOUT
        await page.wait_for_selector(selector, state="visible", timeout=timeout)
        await page.click(selector)
    
    async def wait_and_fill(self, page: Page, selector: str, value: str, timeout: int = None):
        """Wait for input, clear it, and fill with value."""
        timeout = timeout or Config.ELEM_TIMEOUT
        await page.wait_for_selector(selector, state="visible", timeout=timeout)
        await page.fill(selector, value)
    
    async def safe_text(self, page: Page, selector: str, default: str = "") -> str:
        """Get text content of an element, return default if not found."""
        try:
            el = await page.wait_for_selector(selector, timeout=3000)
            if el:
                return (await el.text_content() or "").strip()
        except Exception:
            pass
        return default
    
    async def close(self):
        """Clean shutdown."""
        for name, page in list(self._pages.items()):
            if not page.is_closed():
                await page.close()
        self._pages.clear()
        
        if self._context:
            await self._context.close()
        if self._playwright:
            await self._playwright.stop()
        
        log.info("🌐 Browser closed")
