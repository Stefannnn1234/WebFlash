"""End-to-end test: compiles in the real app and flashes a simulated chip. Needs playwright and a running server."""
import base64, hashlib, sys, time, glob, os
from playwright.sync_api import sync_playwright
URL = os.environ.get('URL', 'http://localhost:8080'); TOOLS = os.environ['WEBFLASH_TOOLS']; SHOT = os.environ.get('SHOT')
def run(pw, chip, board, build, dark=False):
    b = pw.chromium.launch(executable_path=os.environ.get('CHROME') or None)
    c = b.new_context(viewport={'width': 1280, 'height': 800}, color_scheme='dark' if dark else 'light'); p = c.new_page()
    errs = []; p.on('pageerror', lambda e: errs.append(str(e))); p.on('console', lambda m: m.type == 'error' and errs.append(m.text))
    p.expose_function('__md5py', lambda s: hashlib.md5(base64.b64decode(s)).hexdigest())
    p.add_init_script(f"window.__CHIP='{chip}'")
    p.add_init_script(path=os.path.join(os.path.dirname(__file__), 'fake-chip.js'))
    p.goto(URL); p.wait_for_function("document.querySelector('#sketch').value"); p.select_option('#sketch','Blink'); p.wait_for_timeout(400); p.wait_for_function("document.querySelectorAll('#boardlist option').length>100")
    # the fake needs md5 in the page
    p.evaluate("window.__md5=(d)=>window.__md5cache")
    p.evaluate("""()=>{const o=window.__md5;window.__md5=(d)=>window.__md5py(btoa(Array.from(d,c=>String.fromCharCode(c)).join('')))}""")
    lab = p.evaluate("f=>[...document.querySelectorAll('#boardlist option')].find(o=>o.value.endsWith('('+f+')')).value", board)
    p.fill('#board', lab); p.dispatch_event('#board', 'change'); p.wait_for_timeout(1500)
    return b, p, errs
def direct(pw, usb):
    b = pw.chromium.launch(executable_path=os.environ.get('CHROME') or None)
    c = b.new_context(viewport={'width': 1280, 'height': 800}); p = c.new_page(); errs = []; p.on('pageerror', lambda e: errs.append(str(e)))
    p.expose_function('__md5py', lambda s: hashlib.md5(base64.b64decode(s)).hexdigest())
    p.add_init_script(f"window.__CHIP='esp32';window.__USB='{usb}';window.__md5=(d)=>window.__md5py(btoa(Array.from(d,c=>String.fromCharCode(c)).join('')))")
    p.add_init_script(path=os.path.join(os.path.dirname(__file__), 'fake-chip.js'))
    p.goto(URL); p.wait_for_function("document.querySelectorAll('#boardlist option').length>100&&document.querySelector('#sketch').value"); p.select_option('#sketch', 'Blink')
    p.evaluate("()=>{const o=[...document.querySelectorAll('#boardlist option')].find(o=>o.value.endsWith('(esp32)'));const i=document.querySelector('#board');i.value=o.value;i.dispatchEvent(new Event('change'))}"); p.wait_for_timeout(1500)
    done = "document.querySelector('#notice').className&&!document.querySelector('#notice').hidden"
    p.evaluate("document.querySelector('#pickUsb').click()"); p.wait_for_timeout(300)
    for n in (1, 2):
        p.click('#upload'); p.wait_for_timeout(300); p.wait_for_function(done, timeout=180000); p.wait_for_timeout(800)
        if 'Uploaded' not in p.inner_text('#notice'): print(p.inner_text('#notice'), p.inner_text('#out')[-1500:], errs); sys.exit(1)
    got = {x['addr']: base64.b64decode(x['data']) for x in p.evaluate('__chip.writes')}; f = open(TOOLS + '/build/esp32_esp32_esp32/Blink.ino.bin', 'rb').read()
    assert set(got) == {0x1000, 0x8000, 0xe000, 0x10000} and got[0x10000][:len(f)] == f
    assert 'Hello from the browser!' in p.inner_text('#mon')
    p.fill('#sendText', 'ping'); p.press('#sendText', 'Enter'); p.wait_for_timeout(200); assert p.evaluate('__chip.sent') == 'ping\n'
    p.click('#monBtn'); p.wait_for_timeout(400); assert p.evaluate('__chip.claimed.size') == 0
    print('no driver', usb, 'ok; bauds', p.evaluate('__chip.bauds'), 'width', p.evaluate('document.documentElement.scrollWidth'), errs)
    b.close()
def android(pw):
    b = pw.chromium.launch(executable_path=os.environ.get('CHROME') or None); d = dict(pw.devices['Pixel 7']); d.pop('default_browser_type', None); p = b.new_context(**d).new_page()
    p.goto(URL); p.wait_for_function("document.querySelectorAll('#boardlist option').length>100"); p.wait_for_timeout(1000)
    assert 'coming soon' in p.inner_text('#browser') and p.is_hidden('#pickUsb')
    p.click('#upload'); p.wait_for_selector('#notice.bad'); print('android:', p.inner_text('#notice'))
    if SHOT: p.screenshot(path=f'{SHOT}/phone.png')
    b.close()
def main():
    with sync_playwright() as pw:
        for chip, board, fq in (('esp8266', 'nodemcuv2', 'esp8266_esp8266_nodemcuv2'), ('esp32', 'esp32', 'esp32_esp32_esp32')):
            b, p, errs = run(pw, chip, board, fq, dark=chip == 'esp32')
            t = time.time(); p.click('#upload')
            p.wait_for_function("document.querySelector('#notice').className&&!document.querySelector('#notice').hidden", timeout=180000)
            assert p.is_hidden('#browser'); print(chip, round(time.time() - t, 1), 's', p.inner_text('#notice'))
            p.wait_for_timeout(1200)
            w = p.evaluate("window.__chip"); d = f'{TOOLS}/build/{fq}'
            want = {0: d + '/Blink.ino.bin'} if chip == 'esp8266' else {0x1000: d + '/Blink.ino.bootloader.bin', 0x8000: d + '/Blink.ino.partitions.bin', 0xe000: glob.glob(TOOLS + '/data/packages/esp32/hardware/esp32/*/tools/partitions/boot_app0.bin')[0], 0x10000: d + '/Blink.ino.bin'}
            got = {x['addr']: base64.b64decode(x['data']) for x in w['writes']}
            if set(got) != set(want): print(p.inner_text('#out')[-2500:], errs); sys.exit('addresses differ: %s' % got.keys())
            for a, f in want.items():
                x = open(f, 'rb').read(); assert got[a][:len(x)] == x, hex(a); print('  ok', hex(a), len(x))
            assert 'Hello from the browser!' in p.inner_text('#mon'); print('  monitor ok')
            p.fill('#sendText', 'ping'); p.press('#sendText', 'Enter'); p.wait_for_timeout(200); assert p.evaluate('__chip.sent') == 'ping\n'
            if SHOT: p.screenshot(path=f'{SHOT}/{chip}.png')
            p.click('#upload'); p.wait_for_timeout(500)
            p.wait_for_function("document.querySelector('#notice').className&&!document.querySelector('#notice').hidden", timeout=180000); print('  second upload:', p.inner_text('#notice')); p.wait_for_timeout(600)
            if chip == 'esp32':
                p.evaluate("()=>{const o=[...document.querySelectorAll('#boardlist option')].find(o=>o.value.endsWith('(esp32s3)'));const i=document.querySelector('#board');i.value=o.value;i.dispatchEvent(new Event('change'))}"); p.wait_for_timeout(1500)
                n = len(p.evaluate('__chip.writes')); p.click('#upload'); p.wait_for_selector('#notice.bad', timeout=180000)
                print('  wrong board:', p.inner_text('#notice')); assert len(p.evaluate('__chip.writes')) == n
                p.click('#detect'); p.wait_for_selector('#notice.good', timeout=60000); print('  detect:', p.inner_text('#notice'))
                p.evaluate("()=>{document.querySelector('.CodeMirror').CodeMirror.replaceRange('#include <FastLED.h>\\n',{line:0,ch:0},undefined,'+input')}")
                p.click('#verify'); p.wait_for_selector('#notice.bad', timeout=60000); print('  hint:', p.inner_text('#hint').replace('\n', ' '))
                if SHOT: p.screenshot(path=f'{SHOT}/error.png')
                p.evaluate("()=>{document.querySelector('.CodeMirror').CodeMirror.undo()}"); p.wait_for_timeout(1500)
            print('  page errors:', errs); b.close()
        for usb in ('cp210x', 'ftdi', 'cdc', 'jtag', 'ch340'): direct(pw, usb)
        android(pw)
main()
