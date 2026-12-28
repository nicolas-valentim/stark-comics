"""Teste de ponta a ponta da parte social: duas pessoas, três aparelhos, no build de produção.

Uso: npm run build && python3 tests/social.py [quadrinho.cbr]
"""
import datetime as dt, json, re, sys, time, zipfile, io
sys.path.insert(0, __file__.rsplit("/", 1)[0])
extra = sys.argv[1:]
sys.argv = sys.argv[:1]
import e2e
from e2e import FILES, OUT, TMP, Touch, answer, check, close_jarvis, importing, launch, page, pages, say, server, sync_playwright, wait_pages

INFO = """<?xml version="1.0"?><ComicInfo><Series>Heróis &amp; Cia</Series><Number>7</Number><Year>2015</Year><Publisher>Marvel</Publisher>
<Writer>Ana Roteirista</Writer><Penciller>Beto Traço, Caio Nanquim</Penciller><Characters>Capitã Teste, Doutor Exemplo</Characters></ComicInfo>"""
INFOZ = TMP / "Herois e Cia 07 (2015).cbz"
with zipfile.ZipFile(INFOZ, "w") as z:
    for i in range(1, 11):
        z.writestr(f"{i:02}.jpg", page(i))
    z.writestr("ComicInfo.xml", INFO)


class FakeAI(e2e.Fake):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        e2e.SENT.append((dict(self.headers), body))
        if "STARK INSIGHTS" in body["system"]:
            search = {"type": "web_search_tool_result", "content": [{"type": "web_search_result", "title": "Enciclopédia", "url": "https://exemplo.org/edicao"}]}
            cards = {"edicao": {"serie": "Aventura Teste", "numero": "1", "ano": "2020", "editora": "Editora X"}, "cartoes": [
                {"titulo": "Com fonte real", "texto": "Fato confirmado.", "fontes": ["https://exemplo.org/edicao"]},
                {"titulo": "Com fonte inventada", "texto": "Fato não confirmado.", "fontes": ["https://inventado.com/x"]}]}
            content = [search, {"type": "text", "text": json.dumps(cards, ensure_ascii=False)}]
        else:
            content = [{"type": "text", "text": "Resposta."}]
        out = json.dumps({"content": content}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers(); self.wfile.write(out)


e2e.threading.Thread(target=e2e.HTTPServer(("127.0.0.1", 9922), FakeAI).serve_forever, daemon=True).start()
U = "http://localhost:8830/"
IDB = """async(f)=>{const d=await new Promise(r=>{const q=indexedDB.open('stark-comics');q.onsuccess=()=>r(q.result)});
 const all=s=>new Promise(r=>{const q=d.transaction(s).objectStore(s).getAll();q.onsuccess=()=>r(q.result)});
 const out={comics:await all('comics'),sessions:await all('sessions'),files:(await all('files')).length,pages:(await all('pages')).length};d.close();return out}"""


def signup(pg, user, name):
    pg.evaluate("location.hash='entrar'")
    pg.get_by_role("heading", name="Crie sua conta").wait_for()
    pg.get_by_label("Nome", exact=True).fill(name)
    pg.get_by_label("Nome de usuário").fill(user)
    pg.get_by_label("E-mail").fill(f"{user}@teste.com")
    pg.get_by_label(re.compile("^Senha")).fill("senha-forte-1")
    pg.get_by_role("button", name="Criar conta", exact=True).last.click()
    pg.get_by_role("button", name=f"Perfil de {name}").wait_for()


def signin(pg, user, name):
    pg.evaluate("location.hash='entrar'")
    pg.get_by_role("button", name="Já tenho conta").click()
    pg.get_by_label("E-mail ou @usuário").fill(user)
    pg.get_by_label(re.compile("^Senha")).fill("senha-forte-1")
    pg.get_by_role("button", name="Entrar", exact=True).click()
    pg.get_by_role("button", name=f"Perfil de {name}").wait_for()


def until(f, s=20):
    end = time.time() + s
    while time.time() < end:
        v = f()
        if v:
            return v
        time.sleep(0.25)
    return f()


def badge(pg, title):
    a = pg.locator("article", has_text=title).first
    return a.locator("[data-sync]").get_attribute("data-sync")


def main():
    import atexit
    srv = server(8830, PUBLIC_URL="http://localhost:8830", AI_API_KEY="k", AI_BASE_URL="http://127.0.0.1:9922", JARVIS_ACCESS_CODE="so-do-dono", AI_DAILY_PER_ACCOUNT="45", AI_ADULTS_ONLY="1")
    atexit.register(srv.kill)
    with sync_playwright() as pw:
        ca, a1 = launch(pw, "ana1")
        a1.goto(U)
        importing(a1, FILES["main"], FILES["next"])
        a1.evaluate("location.hash='biblioteca'")
        a1.get_by_role("button", name="Ler Aventura Teste 01 (2020)").click(); wait_pages(a1, [1])
        for w in ([2, 3], [4, 5]):
            a1.keyboard.press("ArrowRight"); wait_pages(a1, w)
        time.sleep(5.5)
        a1.evaluate("location.hash='biblioteca'"); time.sleep(0.3)
        s = a1.evaluate(IDB)["sessions"][0]
        check("tempo ativo é medido", 5000 <= s["activeMs"] <= 12000 and s["pagesRead"] == 5, (s["activeMs"], s["pagesRead"]))

        print("Conta e migração")
        signup(a1, "ana.lima", "Ana Lima")
        d = a1.get_by_role("dialog", name="Levar sua biblioteca para a conta"); d.wait_for()
        check("migração conta o que há no aparelho", "Encontrei 2 quadrinhos" in d.inner_text())
        a1.screenshot(path=OUT / "migracao.png")
        before = a1.evaluate(IDB)
        check("nada sai antes da autorização", not any(c.get("owner") for c in before["comics"]))
        check("guardar na conta vem ligado", d.get_by_role("switch", name=re.compile("Guardar na conta")).get_attribute("aria-checked") == "true")
        d.get_by_role("button", name="Autorizar envio de 2").click()
        a1.get_by_role("dialog", name="Migração concluída").wait_for(timeout=30000)
        check("confirma os arquivos enviados", "2 de 2 na nuvem" in a1.get_by_role("dialog", name="Migração concluída").inner_text())
        a1.get_by_role("button", name="Pronto").click()
        after = a1.evaluate(IDB)
        check("arquivos locais continuam", after["pages"] == before["pages"] and after["files"] == 0, (before["pages"], after["pages"]))
        a1.evaluate("location.hash='biblioteca'"); time.sleep(0.4)
        check("selo Sincronizado", badge(a1, "Aventura Teste 01") == "sincronizado", badge(a1, "Aventura Teste 01"))

        print("Segundo aparelho")
        cb, a2 = launch(pw, "ana2", (800, 1280))
        a2.goto(U); signin(a2, "@ana.lima", "Ana Lima")
        a2.evaluate("location.hash='biblioteca'")
        a2.get_by_role("button", name="Ler Aventura Teste 01 (2020)").wait_for()
        check("biblioteca aparece sozinha", a2.locator("main article").count() == 2 and badge(a2, "Aventura Teste 01") == "nuvem")
        check("capa vem da nuvem", until(lambda: a2.locator("main article img").first.evaluate("i=>i.naturalWidth") > 100))
        a2.screenshot(path=OUT / "nuvem.png")
        a2.get_by_role("button", name="Ler Aventura Teste 01 (2020)").click()
        a2.get_by_role("button", name="Baixar para ler").click()
        check("baixa e abre de onde parou", wait_pages(a2, [5], 20000), pages(a2))
        a2.keyboard.press("ArrowRight"); wait_pages(a2, [6]); a2.keyboard.press("ArrowRight"); wait_pages(a2, [7])
        a2.go_back(); a2.get_by_role("button", name="Adicionar aos favoritos").first.wait_for()
        a2.locator("article", has_text="Aventura Teste 01").first.get_by_role("button", name="Adicionar aos favoritos").click()
        time.sleep(4)
        a1.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        ok = until(lambda: next(c for c in a1.evaluate(IDB)["comics"] if "01" in c["title"])["lastPage"] == 6)
        c1 = next(c for c in a1.evaluate(IDB)["comics"] if "01" in c["title"])
        check("progresso e favorito voltam ao primeiro", ok and c1["favorite"] and c1["readPages"] == [0, 1, 2, 3, 4, 5, 6], (c1["lastPage"], c1["readPages"]))
        check("histórico dos dois se soma", until(lambda: len(a1.evaluate(IDB)["sessions"]) == 2))

        print("Conexão ruim")
        big = extra[0] if extra else INFOZ
        n = {"fail": 0}
        def flaky(route):
            if n["fail"] < 1:
                n["fail"] += 1; return route.abort()
            route.continue_()
        parts = []
        a1.on("request", lambda r: parts.append(re.search(r"partNumber=(\d+)|/(\d+)$", r.url)[0].split("=")[-1].strip("/")) if r.method == "PUT" and ("/envios/" in r.url or "partNumber=" in r.url) else None)
        a1.route(re.compile(r"(/api/envios/[^/]+/|partNumber=)(3|1)($|&)") if not extra else re.compile(r"(/api/envios/[^/]+/|partNumber=)3($|&)"), flaky)
        importing(a1, big)
        name = "Guerras" if extra else "Herois"
        a1.evaluate("location.hash='biblioteca'")
        until(lambda: n["fail"]); time.sleep(1)
        check("queda no meio fica Pendente", until(lambda: badge(a1, name) == "pendente", 5), badge(a1, name))
        a1.evaluate("dispatchEvent(new Event('online'))")
        check("retoma e termina", until(lambda: badge(a1, name) == "sincronizado", 60), badge(a1, name))
        if extra:
            check("retomada não reenvia o que já foi", parts.count("1") == 1 and parts.count("2") == 1, parts)
            f = next(c for c in a1.evaluate(IDB)["comics"] if name in c["title"])["cloudFile"]
            check("o CBR original é o que vai para a nuvem", f["format"] == "cbr" and f["bytes"] == __import__("os").path.getsize(big), f["bytes"])
        a1.unroute_all()

        print("Remover e excluir")
        a2.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        a2.get_by_role("button", name="Opções de Aventura Teste 01").click()
        a2.get_by_role("button", name="Excluir").click()
        a2.get_by_role("button", name="Remover deste aparelho").click(); time.sleep(0.6)
        check("remover só daqui mantém na nuvem", badge(a2, "Aventura Teste 01") == "nuvem")
        a2.get_by_role("button", name="Opções de Aventura Teste 02").click()
        a2.get_by_role("button", name="Excluir").click(); a2.get_by_role("button", name="Excluir da conta").click()
        time.sleep(4); a1.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        check("exclusão em outro aparelho não apaga o arquivo daqui", until(lambda: badge(a1, "Aventura Teste 02") == "local"), badge(a1, "Aventura Teste 02"))

        print("Retrospectiva")
        today = dt.date.today(); mon = today - dt.timedelta(days=today.weekday() + 7)
        plan = [(0, 20, 55, 38), (1, 21, 20, 22), (2, 21, 40, 30), (3, 22, 35, 26), (5, 15, 75, 61)]
        rows = []
        for i, (d_, h, m, p) in enumerate(plan):
            t = int(dt.datetime(mon.year, mon.month, mon.day, h, 5).timestamp() * 1000) + d_ * 86_400_000
            rows.append({"id": f"passada{i}", "startedAt": t, "endedAt": t + m * 60000, "activeMs": m * 60000, "pagesRead": p, "fromPage": 0, "toPage": p - 1, "finished": i == 4})
        t0 = rows[0]["startedAt"] - 7 * 86_400_000
        rows.append({"id": "antes0", "startedAt": t0, "endedAt": t0 + 30 * 60000, "activeMs": 30 * 60000, "pagesRead": 40, "fromPage": 0, "toPage": 39})
        a1.evaluate("""async(rows)=>{const d=await new Promise(r=>{const q=indexedDB.open('stark-comics');q.onsuccess=()=>r(q.result)});
          const cs=await new Promise(r=>{const q=d.transaction('comics').objectStore('comics').getAll();q.onsuccess=()=>r(q.result)});
          const c=cs.find(x=>/Guerras|Herois/.test(x.title))||cs[0];const me=JSON.parse(localStorage['stark-conta']).id;
          const tx=d.transaction('sessions','readwrite');for(const r of rows)tx.objectStore('sessions').put({...r,comicId:c.id,title:c.title,owner:me,dirty:Date.now()});
          await new Promise(r=>tx.oncomplete=r);d.close()}""", rows)
        a1.evaluate("location.hash='inicio'"); a1.reload()
        call = a1.get_by_role("button", name=re.compile("Seu Stark Recap chegou")); call.wait_for()
        a1.screenshot(path=OUT / "aviso-recap.png")
        call.click()
        show = a1.get_by_role("dialog", name=re.compile("^Stark Recap"))
        show.wait_for()
        show.get_by_role("button", name="Pausar").click()
        want = {"tempo": ["3,8", "horas"], "paginas": ["177"], "mais-lido": [name], "dia": ["sábado", "4 dias seguidos"], "concluidos": ["1"], "estilo": ["seu estilo de leitor"], "evolucao": ["650%", "3 h 45 min", "30 min"], "final": ["3 h 45 min", "177"]}
        seen = []
        for _ in range(12):
            time.sleep(2.6)
            sc = a1.locator("[data-scene]").last
            sid = sc.get_attribute("data-scene"); seen.append(sid)
            txt = sc.inner_text().lower()
            miss = [w for w in want.get(sid, []) if w.lower() not in txt]
            check(f"tela {sid}", not miss, miss or "")
            a1.screenshot(path=OUT / f"recap-{sid}.png")
            if sid == "final":
                break
            a1.get_by_role("button", name="Próxima").click()
        check("todas as telas, na ordem", seen == ["abertura", "tempo", "paginas", "mais-lido", "dia", "concluidos", "estilo", "evolucao", "final"], seen)
        a1.keyboard.press("ArrowLeft"); time.sleep(1)
        check("voltar", a1.locator("[data-scene]").last.get_attribute("data-scene") == "evolucao")
        a1.get_by_role("button", name="Pular").click(); time.sleep(1)
        a1.get_by_role("button", name="Compartilhar").click()
        sh = a1.get_by_role("dialog", name="Compartilhar retrospectiva"); sh.wait_for(); time.sleep(1.2)
        check("título da HQ começa desmarcado", not sh.get_by_label(re.compile("Quadrinho mais lido")).is_checked())
        from PIL import Image
        for fmt, size in (("Vertical 9:16", (1080, 1920)), ("Quadrado", (1080, 1080))):
            sh.get_by_role("radio", name=fmt).click(); time.sleep(0.6)
            with a1.expect_download() as dl:
                sh.get_by_role("button", name="Salvar imagem").click()
            f = OUT / f"cartao-{size[1]}.png"; dl.value.save_as(f)
            check(f"imagem {fmt}", Image.open(f).size == size, Image.open(f).size)
        sh.get_by_role("button", name="Publicar para amigos").click()
        sh.get_by_role("button", name="Publicada no feed").wait_for()
        sh.get_by_role("button", name="Fechar").click(); time.sleep(0.4)
        a1.get_by_role("button", name="Fechar retrospectiva").click()
        a1.evaluate("location.hash='recap'"); time.sleep(0.8); a1.screenshot(path=OUT / "recap.png", full_page=False)
        t = a1.locator("main").inner_text()
        check("evolução mensal e semanas anteriores", "Comparar semanas" .lower() in t.lower() and "seu ano em leitura" in t.lower())

        print("Amigos")
        cc, b = launch(pw, "bia")
        b.goto(U); signup(b, "bia.souza", "Bia Souza")
        b.evaluate("location.hash='social'")
        b.get_by_role("tab", name="Encontrar").click()
        b.get_by_label("Nome de usuário").fill("@ana.lima"); b.keyboard.press("Enter")
        b.get_by_role("button", name="Adicionar").click()
        b.get_by_role("button", name="Cancelar solicitação").wait_for()
        a1.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        bell = a1.get_by_role("button", name=re.compile("Notificações, 1 nova")); bell.wait_for(timeout=15000)
        bell.click(); a1.get_by_role("button", name=re.compile("Bia Souza quer ser seu amigo")).click()
        a1.get_by_role("button", name="Aceitar").click()
        a1.get_by_role("tab", name="Amigos 1").wait_for(); check("solicitação, notificação e aceite", True)
        b.evaluate("location.hash='inicio'"); b.evaluate("location.hash='social'"); b.get_by_role("tab", name="Feed").click()
        b.get_by_text("compartilhou a retrospectiva da semana").wait_for()
        t = b.locator("main").inner_text()
        check("amiga vê a retrospectiva, sem título de HQ", "177" in t and name not in t)
        b.get_by_role("button", name="Fogo").click(); b.get_by_role("button", name="Fogo, 1").wait_for(); check("reação", True)
        b.screenshot(path=OUT / "feed.png")
        b.evaluate("location.hash='leitor-ana.lima'"); b.get_by_text("prefere manter o perfil privado").wait_for(); check("perfil continua privado para amigos", True)
        a1.evaluate("location.hash='ajustes'")
        a1.get_by_role("switch", name=re.compile("Amigos podem abrir")).click()
        a1.get_by_role("switch", name=re.compile("Mostrar minhas estatísticas")).click(); time.sleep(0.8)
        b.reload(); b.get_by_text("páginas lidas", exact=True).wait_for(); t = b.locator("main").inner_text()
        check("perfil liberado mostra números reais", int(re.search(r"(\d+)\s+páginas lidas", t)[1]) >= 222, re.findall(r"\d+", t)[:6])
        b.screenshot(path=OUT / "perfil-amiga.png")
        a1.screenshot(path=OUT / "ajustes-conta.png")

        print("IA para contas")
        ask = """async()=>{const g=await(await fetch('/api/jarvis')).json();const p=async()=>(await fetch('/api/jarvis',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({kind:'chat',turns:[{role:'user',text:'oi'}],context:{}})})).status;return [g.codeOk,await p()]}"""
        check("conta usa a IA sem código", a1.evaluate(ask) == [True, 200], a1.evaluate(ask))
        import urllib.request
        check("visitante sem conta não usa", json.load(urllib.request.urlopen(U + "api/jarvis"))["codeOk"] is False)
        print("J.A.R.V.I.S. social")
        a1.evaluate("location.hash='perfil'"); time.sleep(0.6); a1.screenshot(path=OUT / "perfil.png")
        a1.get_by_role("button", name="J.A.R.V.I.S.", exact=True).click()
        for q, w in (("Quantas horas li semana passada?", "3 h 45 min"), ("Qual foi meu quadrinho mais lido na semana passada?", name), ("Como está minha evolução em comparação à semana passada?", "177 para"), ("Quais conquistas desbloqueei?", "Origem Secreta"), ("Quantos amigos tenho?", "Bia Souza"), ("Quem dos meus amigos compartilhou uma retrospectiva?", "Nenhum amigo"), ("sincronize", "Todos os arquivos")):
            say(a1, q); r = answer(a1); check(q, w in r, r.replace("\n", " ")[:120])
        a1.get_by_role("button", name="Nova conversa").click(); time.sleep(0.4); a1.screenshot(path=OUT / "ia-confirmar.png")
        before = len(e2e.SENT); say(a1, "qual o sentido da vida?"); r = answer(a1)
        check("sem confirmar a idade, nada vai para a IA", len(e2e.SENT) == before, r[:90])
        a1.get_by_role("button", name="Tenho 18 anos ou mais e aceito").click(); time.sleep(1)
        say(a1, "qual o sentido da vida?"); r = answer(a1); check("depois de confirmar, a IA responde", "Resposta." in r, r[:90])
        close_jarvis(a1)

        print("Stark Insights")
        importing(a1, INFOZ)
        a1.evaluate("location.hash='biblioteca'"); time.sleep(0.3)
        a1.get_by_role("button", name=re.compile("Ler Herois")).click(); wait_pages(a1, [1])
        a1.get_by_role("button", name="Stark Insights").click()
        p = a1.get_by_role("dialog", name="Stark Insights"); p.wait_for()
        p.get_by_role("tab", name="Bastidores").click()
        check("ficha do arquivo (ComicInfo) sem IA", "Beto Traço, Caio Nanquim" in p.inner_text() and "Da ficha do arquivo" in p.inner_text())
        p.get_by_role("button", name="Descobrir curiosidades").click(); p.get_by_text("Com fonte inventada", exact=False).wait_for()
        t = p.inner_text()
        check("fonte real vira link; inventada é descartada", p.get_by_role("link", name="exemplo.org").count() == 1 and "inventado.com" not in t and "sem fonte conferida" in t)
        req = e2e.SENT[-1][1]
        check("pede busca na web e trava spoiler", req["tools"][0]["type"].startswith("web_search") and "página 1 de 10" in req["system"])
        time.sleep(0.5); a1.screenshot(path=OUT / "insights.png")
        p.get_by_role("tab", name="Nesta página").click(); p.get_by_role("button", name="Analisar esta página").click()
        a1.get_by_role("dialog", name=re.compile("Enviar a página 1")).get_by_role("button", name="Autorizar envio").click()
        p.get_by_text("Com fonte real").wait_for(); time.sleep(0.4)
        check("página atual vai como imagem, com autorização", e2e.SENT[-1][1]["messages"][-1]["content"][0]["type"] == "image")
        p.get_by_role("tab", name="Você sabia?").click(); p.get_by_role("button", name="Descobrir curiosidades").click()
        q = p.get_by_role("button", name=re.compile("Com fonte real")); q.wait_for()
        check("você sabia: resposta só ao tocar", p.get_by_text("Fato confirmado.").count() == 0); q.click(); p.get_by_text("Fato confirmado.").wait_for()
        a1.keyboard.press("Escape"); time.sleep(0.4)
        a1.evaluate("location.hash='inicio'")

        print("Aba esquecida")
        cx, x = launch(pw, "relogio")
        x.clock.install()
        x.goto(U); importing(x, FILES["next"]) if False else None
        x.evaluate("1")
        fc = None
        x.get_by_role("button", name="Escolher arquivos").wait_for()
        with x.expect_file_chooser() as fc:
            x.get_by_role("button", name="Escolher arquivos").click()
        fc.value.set_files(str(FILES["next"]))
        for _ in range(40):
            x.clock.run_for(500)
            if x.get_by_role("button", name="Ler", exact=True).count(): break
            time.sleep(0.2)
        x.get_by_role("button", name="Ler", exact=True).click(); x.clock.run_for(1500); time.sleep(0.5)
        for _ in range(3):
            x.keyboard.press("ArrowRight"); x.clock.run_for(20_000)
        for _ in range(8): x.clock.run_for(3_600_000 // 2)   # quatro horas parada
        x.keyboard.press("ArrowRight"); x.clock.run_for(12_000); time.sleep(0.4)
        ss = sorted(x.evaluate(IDB)["sessions"], key=lambda s: s["startedAt"])
        check("quatro horas parada não viram leitura", len(ss) == 2 and ss[0]["activeMs"] < 5 * 60_000, [(round(s["activeMs"] / 60000, 1), s["pagesRead"]) for s in ss])
        cx.close()

        print("Sair, telas pequenas e exclusão")
        a1.evaluate("location.hash='ajustes'"); a1.get_by_role("button", name="Sair", exact=True).click()
        a1.get_by_role("dialog", name="Sair da conta?").get_by_role("button", name="Sair", exact=True).click(); time.sleep(0.8)
        a1.evaluate("location.hash='biblioteca'"); time.sleep(0.5)
        check("ao sair, a biblioteca da conta some da tela", a1.locator("main article").count() == 1, a1.locator("main article").count())
        signin(a1, "ana.lima@teste.com", "Ana Lima"); time.sleep(1)
        d = a1.get_by_role("dialog", name="Levar sua biblioteca para a conta")
        if d.count(): d.get_by_role("button", name="Agora não").click()
        a1.evaluate("location.hash='biblioteca'"); time.sleep(0.8)
        check("ao voltar, reaparece", a1.locator("main article").count() >= 3, a1.locator("main article").count())
        a2.set_viewport_size({"width": 360, "height": 740})
        for h in ("inicio", "biblioteca", "recap", "social", "perfil", "ajustes"):
            a2.evaluate(f"location.hash='{h}'"); time.sleep(0.5)
            o = a2.evaluate("document.querySelector('main').scrollWidth-document.querySelector('main').clientWidth")
            check(f"celular sem rolagem lateral: {h}", o <= 0, o)
        a1.evaluate("location.hash='ajustes'"); a1.get_by_role("button", name="Excluir conta").click()
        a1.get_by_label("Digite sua senha para confirmar").fill("senha-forte-1"); a1.get_by_role("button", name="Excluir minha conta").click()
        a1.get_by_role("button", name="Perfil", exact=True).wait_for(); time.sleep(0.8)
        cs = a1.evaluate(IDB)["comics"]
        check("excluir a conta preserva o que está no aparelho", len(cs) >= 3 and not any(c.get("owner") for c in cs), len(cs))
        for n_, c in (("ana1", ca), ("ana2", cb), ("bia", cc)):
            check(f"sem erros no console: {n_}", not c.errors, c.errors[:2])
            c.close()
    srv.terminate()
    print("TUDO CERTO" if not e2e.failures else f"{len(e2e.failures)} FALHA(S): {'; '.join(e2e.failures)}")
    sys.exit(bool(e2e.failures))


main()
