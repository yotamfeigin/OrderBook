// Optional browser QA, separate from the zero-dependency engine test suite.
// Install Playwright and its Chromium browser, then run node scripts/browser-smoke.cjs.
// CHROME_BIN can point to an existing Chrome executable instead.
const {chromium}=require('playwright');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createDemo} = require('../server.js');
(async()=>{
  const server=createDemo();
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1365,height:925}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',x=>errors.push(String(x)));
    await page.goto(pathToFileURL(path.resolve(__dirname,'../index.html')).href);
    await page.setViewportSize({width:390,height:840});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await page.setViewportSize({width:1365,height:925});
    const click=id=>page.locator('#'+id).click();
    const fill=(id,v)=>page.locator('#'+id).fill(v);
    const tx=id=>page.locator('#'+id).textContent();
    assert.equal(await tx('bid'),'$99.98');assert.equal(await tx('ask'),'$100.02');
    await click('submit');assert.equal(await tx('order-count'),'1');
    await page.locator('[data-cancel]').click();assert.equal(await tx('order-count'),'0');
    await fill('price','5.123');assert.equal(await page.locator('#submit').isDisabled(),true);
    await page.locator('#asks .row').first().click();
    assert.equal(await page.locator('#price').inputValue(),'100.02');
    await click('market');await fill('qty','200');await click('submit');
    assert.equal(await tx('last'),'$100.03');
    assert.equal(await page.locator('#asks .row span').first().textContent(),'53');
    await click('guide');await click('clear');await click('yes');
    await click('sell');await fill('price','100.00');await fill('qty','10');await click('submit');await click('submit');
    await click('buy');await click('market');await fill('qty','15');await click('submit');
    assert.equal(await tx('order-count'),'1');assert.match(await tx('orders'),/Sell 5/);
    assert.equal(await tx('volume'),'15');
    await click('history');await click('reset');await click('yes');assert.equal(await tx('last'),'$100.00');
    await click('step');await click('run');await page.waitForTimeout(700);await click('run');
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url='http://127.0.0.1:'+server.address().port+'/';
    const second=await browser.newPage();
    second.setDefaultTimeout(5000);
    second.on('pageerror',x=>errors.push(String(x)));
    await Promise.all([page.goto(url),second.goto(url)]);
    await click('submit');
    await second.locator('[data-cancel]').click();
    await page.getByText('No resting orders').waitFor();
    await click('market');await click('submit');
    await second.locator('#last').filter({hasText:'$100.02'}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Offline and multi-tab UI smoke checks passed');
  }finally {await browser.close();server.close();server.closeAllConnections()}
})().catch(e=>{console.error(e);process.exitCode=1})
