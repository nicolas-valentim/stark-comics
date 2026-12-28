"""Testes de ponta a ponta em um tablet simulado (toque, 1280x800), contra o build de produção.

Uso: npm run build && python3 tests/e2e.py [arquivo.cbr ...]
Precisa de: pip install playwright pillow && playwright install chromium
O programa `rar`, se existir, gera CBRs de teste (RAR 5, sólido e com senha).
"""
import io, json, os, random, re, shutil, subprocess, sys, tempfile, threading, time, zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "tests" / "out"
OUT.mkdir(exist_ok=True)
TMP = Path(tempfile.mkdtemp())
FONT = lambda s: ImageFont.load_default(size=s)
failures = []


def check(name, ok, extra=""):
    print(("  ok    " if ok else "  FALHA ") + name + (f"  [{extra}]" if extra or not ok else ""))
    if not ok:
        failures.append(name)


# ---------- Arquivos de teste ----------

def page(n, w=900, h=1380, fmt="JPEG"):
    im = Image.new("RGB", (w, h), (238, 234, 224))
    d = ImageDraw.Draw(im)
    rnd = random.Random(n)
    for x, y, a, b in ((40, 40, w - 40, h // 3), (40, h // 3 + 20, w // 2 - 10, h - 40), (w // 2 + 10, h // 3 + 20, w - 40, h - 40)):
        d.rectangle((x, y, a, b), fill=tuple(rnd.randint(40, 220) for _ in range(3)), outline="black", width=6)
    d.text((w / 2, h / 2), str(n), font=FONT(300), fill="white", stroke_width=12, stroke_fill="black", anchor="mm")
    b = io.BytesIO()
    im.save(b, fmt, quality=80)
    return b.getvalue()


def cbz(name, count, wide=(), names=lambda i: f"pg{i}.jpg", extra=()):
    f = TMP / name
    with zipfile.ZipFile(f, "w") as z:
        order = list(range(1, count + 1))
        random.Random(1).shuffle(order)  # ordem embaralhada: o app precisa ordenar 2 antes de 10
        for i in order:
            z.writestr(names(i), page(i, 1800 if i in wide else 900))
        z.writestr("__MACOSX/pg1.jpg", b"lixo")
        z.writestr("ComicInfo.xml", "<x/>")
        for n, data in extra:
            z.writestr(n, data)
    return f


def rar(name, count, *flags):
    if not shutil.which("rar"):
        return None
    d = TMP / ("src-" + name)
    d.mkdir()
    for i in range(1, count + 1):
        (d / f"{i}.png").write_bytes(page(i, 500, 760, "PNG"))
    f = TMP / name
    subprocess.run(["rar", "a", "-ep", "-inul", *flags, str(f)[:-4] + ".rar", str(d)], check=True)
    Path(str(f)[:-4] + ".rar").rename(f)
    return f


FILES = {
    "main": cbz("Aventura_Teste_01_(2020)_(SCAN).cbz", 24, wide=(8,)),
    "next": cbz("Aventura Teste 02 (2020).zip", 12),
    "mixed": TMP / "Formatos.cbz",
    "fakeext": TMP / "Zip Disfarçado.cbr",
    "text": TMP / "texto.cbz",
    "empty": TMP / "vazio.cbr",
    "noimg": TMP / "sem imagens.zip",
    "trunc": TMP / "truncado.cbz",
    "locked": TMP / "senha.cbz",
}
with zipfile.ZipFile(FILES["mixed"], "w") as z:
    for i, f in enumerate(("PNG", "WEBP", "GIF", "BMP", "JPEG"), 1):
        z.writestr(f"p{i}.jpg", page(i, 600, 900, f))
    z.writestr("p6.jpg", b"\xff\xd8 quebrada")
shutil.copy(cbz("x.cbz", 3), FILES["fakeext"])
FILES["text"].write_text("isto não é um quadrinho" * 20)
FILES["empty"].write_bytes(b"")
with zipfile.ZipFile(FILES["noimg"], "w") as z:
    z.writestr("leia.txt", "oi")
FILES["trunc"].write_bytes(FILES["main"].read_bytes()[:200_000])
raw = bytearray(cbz("y.cbz", 2).read_bytes())
for sig, off in ((b"PK\x01\x02", 8), (b"PK\x03\x04", 6)):
    for m in re.finditer(re.escape(sig), bytes(raw)):
        raw[m.start() + off] |= 1
FILES["locked"].write_bytes(raw)
R5 = rar("Rar Cinco 5.cbr", 12, "-ma5", "-s", "-m5")
RP = rar("Rar Senha 1.cbr", 2, "-psegredo")


# ---------- Provedor de IA falso (só para conferir o que o servidor envia) ----------

SENT = []


class Fake(BaseHTTPRequestHandler):
    mode = "ok"

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        SENT.append((dict(self.headers), body))
        if Fake.mode == "401":
            self.send_response(401); self.end_headers(); return
        last = body["messages"][-1]["content"]
        if "Responda somente com JSON" in body["system"]:
            nums = re.search(r"páginas ([\d, ]+)\.", last[-1]["text"]).group(1).split(", ")
            text = json.dumps([{"page": int(n), "text": f"nota da página {n}"} for n in nums])
        elif "largura" in str(last):
            text = "Ajustado, com prazer.\n[[comando: ajustar à largura]]\n[[comando: excluir Aventura Teste 01]]"
        else:
            text = "**Resumo** do teste:\n- primeiro\n- segundo"
        out = json.dumps({"content": [{"type": "text", "text": text}]}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers()
        self.wfile.write(out)


threading.Thread(target=HTTPServer(("127.0.0.1", 9911), Fake).serve_forever, daemon=True).start()


def server(port, **env):
    p = subprocess.Popen(["node", "dist-server/index.mjs"], cwd=ROOT, env={**os.environ, "PORT": str(port), "DATA_DIR": str(TMP / f"dados{port}"), **env}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    import urllib.request
    for _ in range(100):  # o banco embutido leva alguns segundos para nascer
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/config", timeout=1); break
        except Exception:
            time.sleep(0.2)
    return p


GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]


def launch(pw, profile, size=(1280, 800)):
    c = pw.chromium.launch_persistent_context(str(TMP / profile), headless=True, viewport={"width": size[0], "height": size[1]}, has_touch=True, device_scale_factor=1.5, args=GL, locale="pt-BR", accept_downloads=True)
    pg = c.pages[0]
    c.errors = []
    pop = pg.get_by_role("dialog", name=re.compile("^Conquista"))
    pg.add_locator_handler(pop.first, lambda: pg.evaluate("document.querySelectorAll('[role=dialog][aria-label^=Conquista]:not([inert]) button').forEach(b=>b.click())"), no_wait_after=True)
    pg.on("pageerror", lambda e: c.errors.append(str(e)))
    pg.on("console", lambda m: c.errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
    return c, pg


class Touch:
    def __init__(self, c, pg):
        self.cdp = c.new_cdp_session(pg)

    def send(self, t, pts=()):
        self.cdp.send("Input.dispatchTouchEvent", {"type": t, "touchPoints": [{"x": x, "y": y, "id": i} for i, (x, y) in enumerate(pts)]})

    def drag(self, a, b, steps=12, hold=0, release=True):
        self.send("touchStart", [a])
        for i in range(1, steps + 1):
            self.send("touchMove", [(a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps)])
            time.sleep(0.012)
        time.sleep(hold)
        if release:
            self.send("touchEnd")

    def pinch(self, c, d0, d1, steps=10):
        P = lambda d: [(c[0] - d / 2, c[1]), (c[0] + d / 2, c[1])]
        self.send("touchStart", [P(d0)[0]]); self.send("touchStart", P(d0))
        for i in range(1, steps + 1):
            self.send("touchMove", P(d0 + (d1 - d0) * i / steps)); time.sleep(0.012)
        self.send("touchEnd")


def pages(pg):
    return [int(x.split()[-1]) for x in pg.locator("[data-current] img").evaluate_all("a=>a.map(x=>x.alt)")]


def wait_pages(pg, want, ms=4000):
    end = time.time() + ms / 1000
    while time.time() < end:
        if pages(pg) == want:
            time.sleep(0.12)
            return True
        time.sleep(0.05)
    return False


def importing(pg, *files):
    pg.evaluate("location.hash='inicio'")
    with pg.expect_file_chooser() as fc:
        if pg.get_by_role("button", name=re.compile("^Escolher (mais )?arquivos")).count() == 0:
            pg.get_by_role("button", name="Importar", exact=True).first.click()
        pg.get_by_role("button", name=re.compile("^Escolher (mais )?arquivos")).last.click()
    fc.value.set_files([str(f) for f in files])
    dlg = pg.get_by_role("dialog", name="Importar quadrinhos")
    dlg.wait_for()
    pg.wait_for_function("()=>!document.querySelector('[role=dialog] .animate-spin') && !document.querySelector('[role=dialog]')?.innerText.includes('Na fila')", timeout=120000)
    text = dlg.inner_text()
    dlg.get_by_role("button", name="Fechar").click()
    dlg.wait_for(state="detached")
    return text


def say(pg, text):
    if not pg.get_by_role("dialog", name="J.A.R.V.I.S.").count():
        pg.keyboard.press("j") if "#ler" in pg.url else pg.get_by_role("button", name="Abrir J.A.R.V.I.S.").click()
    box = pg.get_by_label("Mensagem para o J.A.R.V.I.S.")
    box.fill(text)
    box.press("Enter")


def answer(pg):
    pg.wait_for_function("()=>!document.querySelector('aside [role=status]')", timeout=30000)
    time.sleep(0.1)
    return pg.locator("aside ol > li").last.inner_text()


def close_jarvis(pg):
    pg.locator("aside").get_by_role("button", name="Fechar").click()
    pg.locator("aside").wait_for(state="detached")


def main():
    srv = server(8801)
    ai = server(8802, AI_API_KEY="chave-secreta", AI_BASE_URL="http://127.0.0.1:9911", JARVIS_ACCESS_CODE="abc123", RATE_LIMIT_PER_MINUTE="30")
    with sync_playwright() as pw:
        c, pg = launch(pw, "a")
        T = Touch(c, pg)
        pg.goto("http://localhost:8801/")
        pg.get_by_role("heading", name="Traga seu primeiro quadrinho").wait_for()

        print("Importação")
        t = importing(pg, FILES["main"], FILES["next"])
        check("CBZ e ZIP", "24 páginas prontas" in t and "12 páginas prontas" in t, "")
        check("nome limpo", "Aventura Teste 01 (2020)" in t and "SCAN" not in t)
        t = importing(pg, FILES["mixed"], FILES["fakeext"])
        check("PNG, WEBP, GIF, BMP e página quebrada", "5 páginas prontas" in t and "1 página não pôde ser lida" in t, t.replace("\n", " ")[-160:])
        check("ZIP com extensão .cbr", "3 páginas prontas" in t)
        t = importing(pg, FILES["text"], FILES["empty"], FILES["noimg"], FILES["trunc"], FILES["locked"], FILES["main"])
        for k in ("não é um CBR, CBZ ou ZIP válido", "O arquivo está vazio", "Não há imagens", "está danificado", "protegido por senha", "já está na biblioteca"):
            check("erro claro: " + k, k in t)
        if R5:
            t = importing(pg, R5, RP)
            check("CBR em RAR 5 sólido", "12 páginas prontas" in t, t.replace("\n", " ")[-200:])
            check("CBR com senha", "protegido por senha" in t)
        for f in sys.argv[1:]:
            t0 = time.time()
            t = importing(pg, f)
            check(f"arquivo real: {Path(f).name}", "páginas prontas" in t, f"{re.search(r'(\d+) páginas', t).group(1) if 'páginas prontas' in t else t}, {time.time()-t0:.1f} s")
        orphans = pg.evaluate("""async()=>{const d=await new Promise(r=>{const q=indexedDB.open('stark-comics');q.onsuccess=()=>r(q.result)});
            const all=s=>new Promise(r=>{const q=d.transaction(s).objectStore(s).getAllKeys();q.onsuccess=()=>r(q.result)});
            const ids=new Set(await all('comics'));const n=(await all('pages')).filter(k=>!ids.has(k[0])).length;d.close();return n}""")
        check("falhas não deixam restos no banco", orphans == 0, orphans)
        pg.screenshot(path=OUT / "inicio.png")

        print("Leitor, duas páginas")
        pg.evaluate("location.hash='biblioteca'")
        pg.get_by_role("button", name="Ler Aventura Teste 01 (2020)").tap()
        check("abre na capa", wait_pages(pg, [1]))
        pg.touchscreen.tap(1200, 400)
        check("toque à direita avança com capa sozinha", wait_pages(pg, [2, 3]), pages(pg))
        T.drag((1150, 600), (500, 560))
        check("arrastar a folha avança", wait_pages(pg, [4, 5]), pages(pg))
        T.drag((150, 300), (800, 340))
        check("arrastar para o outro lado volta", wait_pages(pg, [2, 3]), pages(pg))
        T.drag((1150, 600), (1060, 600), hold=0.25)
        time.sleep(0.9)
        check("arraste curto devolve a folha", pages(pg) == [2, 3], pages(pg))
        T.drag((1150, 600), (620, 540), hold=0.15, release=False)
        pg.screenshot(path=OUT / "folha.png")
        T.send("touchEnd"); wait_pages(pg, [4, 5])
        for _ in range(3):
            pg.keyboard.press("ArrowRight")
        check("toques rápidos não se perdem; página dupla fica sozinha", wait_pages(pg, [9, 10]), pages(pg))
        pg.keyboard.press("ArrowLeft")
        check("página dupla ocupa as duas folhas", wait_pages(pg, [8]), pages(pg))
        T.pinch((640, 400), 200, 500)
        s = pg.locator("[data-current]").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).a")
        check("pinça amplia", 2.2 < s < 2.8, round(s, 2))
        x0 = pg.locator("[data-current]").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).e")
        T.drag((700, 400), (560, 400), hold=0.12); time.sleep(0.7)
        x1 = pg.locator("[data-current]").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).e")
        check("ampliada, arrastar move sem virar", pages(pg) == [8] and x1 < x0 - 100, f"{x0:.0f}->{x1:.0f}")
        pg.touchscreen.tap(640, 400); pg.touchscreen.tap(640, 400); time.sleep(0.5)
        s = pg.locator("[data-current]").evaluate("e=>new DOMMatrix(getComputedStyle(e).transform).a")
        check("toque duplo volta ao normal", abs(s - 1) < 0.01, s)
        time.sleep(0.3)
        time.sleep(0.4)
        if not pg.get_by_role("button", name="Miniaturas").count():
            pg.touchscreen.tap(640, 400)
        pg.get_by_role("button", name="Miniaturas").wait_for()
        check("toque central mostra os controles", True)
        pg.get_by_role("button", name="Miniaturas").tap()
        pg.get_by_role("button", name="Página 15").tap()
        check("miniatura leva à página", wait_pages(pg, [15, 16]), pages(pg))
        pg.keyboard.press("g"); pg.get_by_label("De 1 a 24").fill("20"); pg.keyboard.press("Enter")
        check("ir para a página 20", wait_pages(pg, [19, 20]) , pages(pg))
        loaded = pg.evaluate("performance.memory ? document.images.length : 0")
        check("poucas páginas na memória", loaded <= 8, loaded)

        print("Outros modos")
        def mode(label, name):
            time.sleep(0.6)
            pg.touchscreen.tap(640, 400) if not pg.get_by_role("button", name="Ajustes de leitura").count() else None
            pg.get_by_role("button", name="Ajustes de leitura").tap()
            pg.get_by_role("radiogroup", name=label).get_by_role("radio", name=name).tap()
            pg.get_by_role("dialog", name="Ajustes de leitura").get_by_role("button", name="Fechar").tap()
            time.sleep(0.5)
        time.sleep(0.5)
        mode("Virada de página", "Slide")
        pg.keyboard.press("ArrowRight")
        check("slide", wait_pages(pg, [21, 22]), pages(pg))
        mode("Virada de página", "Instantâneo")
        pg.keyboard.press("ArrowRight")
        check("instantâneo", wait_pages(pg, [23, 24], 300), pages(pg))
        pg.keyboard.press("ArrowRight")
        pg.get_by_role("dialog", name="Fim da edição").wait_for()
        check("fim sugere a próxima edição", pg.get_by_role("button", name="Ler Aventura Teste 02 (2020)").count() == 1)
        pg.get_by_role("button", name="Continuar na última página").tap()
        time.sleep(0.4)
        mode("Virada de página", "Page Flip 3D")
        mode("Modo de leitura", "Rolagem")
        pg.locator("[data-testid=scroll]").wait_for()
        pg.keyboard.press("Home"); time.sleep(0.4)
        T.drag((640, 700), (640, 100), steps=20); time.sleep(0.8)
        y = pg.locator("[data-testid=scroll]").evaluate("e=>e.scrollTop")
        check("rolagem contínua", y > 300, round(y))
        w0 = pg.locator("[data-testid=scroll] > div").evaluate("e=>e.offsetWidth")
        T.pinch((640, 400), 200, 400); time.sleep(0.3)
        w1 = pg.locator("[data-testid=scroll] > div").evaluate("e=>e.offsetWidth")
        check("pinça na rolagem", w1 > w0 * 1.6, f"{w0}->{w1}")
        pg.screenshot(path=OUT / "rolagem.png")
        mode("Modo de leitura", "Auto")
        pg.keyboard.press("g"); pg.get_by_label("De 1 a 24").fill("12"); pg.keyboard.press("Enter"); wait_pages(pg, [11, 12])
        pg.set_viewport_size({"width": 800, "height": 1280}); time.sleep(0.5)
        check("em pé, uma página por vez", len(pages(pg)) == 1, pages(pg))
        p0 = pages(pg)[0]
        T.drag((720, 900), (260, 840), hold=0.1, release=False)
        pg.screenshot(path=OUT / "folha-em-pe.png")
        T.send("touchEnd")
        check("folha 3D em página única", wait_pages(pg, [p0 + 1]), pages(pg))
        pg.set_viewport_size({"width": 1280, "height": 800}); time.sleep(0.5)
        check("deitado, duas páginas, no mesmo ponto", p0 + 1 in pages(pg), pages(pg))

        print("J.A.R.V.I.S. local")
        say(pg, "JARVIS, mude para uma página"); a = answer(pg)
        check("mudar o modo", "Uma página" in a and len(pages(pg)) == 1, a)
        say(pg, "JARVIS, mude para duas páginas"); answer(pg)
        say(pg, "reinicie a leitura")
        pg.get_by_role("dialog", name="Reiniciar leitura?").get_by_role("button", name="Reiniciar leitura").click(); answer(pg)
        check("reiniciar leitura, com confirmação", wait_pages(pg, [1]), pages(pg))
        say(pg, "vá para a página 12"); a = answer(pg)
        check("ir para página", "Página 12" in a and wait_pages(pg, [11, 12]), pages(pg))
        for q, want in (
            ("JARVIS, desative a animação.", "desativadas"), ("ative a animação", "ativadas"),
            ("em que página eu parei?", "página 12 de 24"), ("JARVIS, quais quadrinhos ainda não terminei?", "ainda não aberta"),
            ("procure aventura 2", "Aventura Teste 02"), ("favorite", "favoritos"), ("organize minha biblioteca", "Aventura Teste (2)"),
            ("como importar arquivos?", "CBR, CBZ ou ZIP"), ("quanto espaço estou usando?", "ocupam"),
            ("me explique quem são os Illuminati", "modo limitado"), ("faça um resumo do que aconteceu até aqui", "prefiro não inventar"),
        ):
            say(pg, q); a = answer(pg)
            check(q, want in a, a.replace("\n", " ")[:110])
        pg.screenshot(path=OUT / "jarvis.png")
        close_jarvis(pg)
        check("sem erros no console", not c.errors, c.errors[:3])
        pg.evaluate("location.hash='inicio'"); time.sleep(0.6)
        pg.evaluate("navigator.serviceWorker.ready.then(()=>1)")
        time.sleep(1)
        c.close()

        print("Persistência e offline")
        srv.terminate(); srv.wait()
        c, pg = launch(pw, "a")
        pg.goto("http://localhost:8801/")
        pg.get_by_role("heading", name="Aventura Teste 01 (2020)").first.wait_for()
        check("abre sem servidor, com a biblioteca", True)
        pg.screenshot(path=OUT / "inicio-lendo.png")
        check("progresso guardado", "Página 12 de 24" in pg.locator("main").inner_text())
        pg.get_by_role("button", name="Continuar", exact=True).click()
        check("lê offline de onde parou", wait_pages(pg, [11, 12]), pages(pg))
        pg.go_back(); pg.locator("main").wait_for()
        check("botão voltar do Android fecha o leitor", True)

        print("Gerenciar, backup e restauração")
        pg.evaluate("location.hash='ajustes'")
        with pg.expect_download(timeout=60000) as dl:
            pg.evaluate("delete window.showSaveFilePicker")
            pg.get_by_role("button", name=re.compile("^Backup completo")).click()
        dl.value.save_as(TMP / "completo.zip")
        with pg.expect_download() as dl:
            pg.get_by_role("button", name=re.compile("^Só dados")).click()
        dl.value.save_as(TMP / "dados.zip")
        z = zipfile.ZipFile(TMP / "completo.zip")
        check("backup é um ZIP íntegro", z.testzip() is None and len(z.namelist()) > 50, len(z.namelist()))
        check("código de acesso fora do backup", "accessCode" not in z.read("backup.json").decode())
        pg.evaluate("location.hash='biblioteca'")
        pg.get_by_role("button", name="Opções de Formatos").click()
        pg.get_by_role("button", name="Renomear").click()
        pg.get_by_role("textbox", name="Nome", exact=True).fill("Novo nome"); pg.keyboard.press("Enter")
        pg.get_by_role("heading", name="Novo nome").wait_for(); check("renomear", True)
        pg.get_by_role("button", name="Opções de Novo nome").click(); pg.get_by_role("button", name="Excluir").click()
        pg.get_by_role("dialog", name="Excluir quadrinho?").get_by_role("button", name="Cancelar").click()
        check("excluir pede confirmação", pg.get_by_role("heading", name="Novo nome").count() == 1)
        time.sleep(0.4)
        pg.get_by_role("button", name="Opções de Novo nome").click(); pg.get_by_role("button", name="Excluir").click()
        pg.get_by_role("dialog", name="Excluir quadrinho?").get_by_role("button", name="Excluir").click()
        pg.get_by_role("heading", name="Novo nome").wait_for(state="detached"); check("excluir", True)
        pg.get_by_label("Buscar por nome").fill("AVENTURA"); time.sleep(0.3)
        check("busca", pg.locator("main article").count() == 2, pg.locator("main article").count())
        c.close()

        srv = server(8801)
        c, pg = launch(pw, "b", (800, 1280))
        pg.goto("http://localhost:8801/#ajustes")
        pg.locator("[data-testid=restore]").set_input_files(str(TMP / "dados.zip"))
        pg.get_by_text("você importar o arquivo").wait_for()
        importing(pg, FILES["main"])
        check("progresso de backup só de dados volta com o arquivo", "Página 12 de 24" in pg.locator("main").inner_text())
        pg.evaluate("location.hash='ajustes'")
        pg.locator("[data-testid=restore]").set_input_files(str(TMP / "completo.zip"))
        pg.get_by_text(re.compile("quadrinhos restaurados")).wait_for(timeout=60000)
        pg.screenshot(path=OUT / "ajustes.png")
        pg.evaluate("location.hash='biblioteca'"); time.sleep(0.6)
        n = pg.locator("main article").count()
        check("backup completo restaurado sem duplicar", n == 4 + bool(R5) + len(sys.argv[1:]), n)
        pg.screenshot(path=OUT / "biblioteca-em-pe.png")
        pg.evaluate("location.hash='inicio'"); time.sleep(0.5); pg.screenshot(path=OUT / "inicio-em-pe.png")
        pg.set_viewport_size({"width": 360, "height": 740})
        for h in ("inicio", "biblioteca", "historico", "ajustes", "recap", "social", "perfil", "entrar"):
            pg.evaluate(f"location.hash='{h}'"); time.sleep(0.3)
            over = pg.evaluate("document.querySelector('main').scrollWidth-document.querySelector('main').clientWidth")
            check(f"sem rolagem lateral no celular: {h}", over <= 0, over)
        check("sem erros no console", not c.errors, c.errors[:3])
        c.close()

        print("IA pelo servidor (provedor falso)")
        c, pg = launch(pw, "c")
        pg.goto("http://localhost:8802/")
        importing(pg, FILES["main"])
        pg.get_by_role("button", name="Começar a ler").click()
        wait_pages(pg, [1])
        for w in ([2, 3], [4, 5]):
            pg.keyboard.press("ArrowRight"); wait_pages(pg, w)
        say(pg, "quem é o vilão clássico?"); a = answer(pg)
        check("sem código, a IA fica fechada", "entre na sua conta" in a.lower() and not SENT, a[:90])
        pg.evaluate("s=>{const k='stark-settings';localStorage.setItem(k,JSON.stringify({...JSON.parse(localStorage.getItem(k)||'{}'),accessCode:s}))}", "abc123")
        pg.reload(); wait_pages(pg, [4, 5]) or wait_pages(pg, [5]); time.sleep(0.5)
        say(pg, "faça um resumo do que aconteceu até aqui")
        d = pg.get_by_role("dialog", name=re.compile("Enviar 5 páginas"))
        d.wait_for(); check("pede autorização e diz quantas páginas", not SENT)
        d.get_by_role("button", name="Não enviar").click(); a = answer(pg)
        check("recusa: nada sai do aparelho", not SENT and "descreva a cena" in a, a[:90])
        say(pg, "faça um resumo do que aconteceu até aqui")
        pg.get_by_role("button", name="Autorizar envio").click(); a = answer(pg)
        check("resumo", "Resumo do teste" in a.replace("\n", " "), a[:60])
        imgs = [b["text"] for _, m in SENT for x in m["messages"] if isinstance(x["content"], list) for b in x["content"] if b["type"] == "text"]
        sent_pages = sorted(int(n) for t in imgs for n in re.search(r"páginas ([\d, ]+)\.", t).group(1).split(", "))
        check("só páginas já lidas foram enviadas", sent_pages == [1, 2, 3, 4, 5], sent_pages)
        check("regra antispoiler com a página atual", "página 5 de 24" in SENT[-1][1]["system"] and "p.5: nota" in SENT[-1][1]["system"])
        n = len(SENT)
        say(pg, "e quem apareceu nesta história?"); answer(pg)
        check("não reenvia páginas já anotadas", len(SENT) == n + 1, len(SENT) - n)
        say(pg, "deixe a página na largura toda"); a = answer(pg); time.sleep(0.3)
        fit = pg.evaluate("JSON.parse(localStorage['stark-settings']).fit")
        check("IA controla o leitor por comando autorizado", fit == "width" and "[[" not in a, fit)
        check("IA não consegue excluir", pg.get_by_role("dialog", name=re.compile("Excluir")).count() == 0)
        Fake.mode = "401"
        say(pg, "fale sobre viagem no tempo"); a = answer(pg)
        check("erro de credencial explicado", "chave de API" in a, a)
        Fake.mode = "ok"
        js = pg.evaluate("async()=>{let t='';for(const s of document.scripts)if(s.src)t+=await(await fetch(s.src)).text();return t}")
        check("chave fora do navegador", "chave-secreta" not in js and "chave-secreta" not in pg.content())
        post = lambda body, **h: c.request.post("http://localhost:8802/api/jarvis", data=json.dumps(body), headers={"content-type": "application/json", "x-jarvis-code": "abc123", **h})
        chat = {"kind": "chat", "turns": [{"role": "user", "text": "oi"}], "context": {"reading": {"title": "T", "page": 5, "totalPages": 24, "readPages": "1-5", "notes": [{"page": 9, "text": "SEGREDO"}]}}}
        post(chat); check("servidor descarta notas futuras", "SEGREDO" not in json.dumps(SENT[-1][1]))
        check("pedido malformado: 400", post({"kind": "x"}).status == 400)
        check("outra origem: 403", post(chat, origin="https://exemplo.com").status == 403)
        check("código errado: 401", post(chat, **{"x-jarvis-code": "errado"}).status == 401)
        check("limite de requisições: 429", 429 in [post(chat).status for _ in range(35)])
        check("arquivos fora de dist: bloqueados", c.request.get("http://localhost:8802/..%2f.env.example").status in (403, 404))
        check("sem erros no console", not c.errors, c.errors[:3])
        c.close()
    srv.terminate(); ai.terminate()
    print(f"\n{'TUDO CERTO' if not failures else str(len(failures)) + ' FALHA(S): ' + '; '.join(failures)}")
    sys.exit(bool(failures))


if __name__ == "__main__":
    main()
