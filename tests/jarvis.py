"""Cérebro local do J.A.R.V.I.S.: conversa, recomendações, memória, pesquisa (Wikipédia simulada) e ciclo com IA simulada."""
import json, re, sys, time, threading, urllib.parse
sys.path.insert(0, __file__.rsplit("/", 1)[0])
import e2e
from e2e import *

ARTICLES = {
    "Thanos": "Thanos é um supervilão fictício das histórias em quadrinhos da Marvel Comics. Sua primeira aparição foi em The Invincible Iron Man 55, em 1973. Ele matou metade do universo em uma saga famosa.\n\n\n== Poderes e habilidades ==\nThanos tem força sobre-humana e resistência enorme. É capaz de disparar energia cósmica.\n\n\n== Criação ==\nO personagem foi criado pelo escritor e desenhista Jim Starlin.",
}
def wiki(route):
    q = urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query)
    name = (q.get("titles") or q.get("gsrsearch"))[0]
    pages = [{"index": 1, "title": t, "extract": b if "titles" in q else b.split("\n\n\n")[0], "fullurl": f"https://pt.wikipedia.org/wiki/{t}"} for t, b in ARTICLES.items() if t.lower() in name.lower() and '(' not in name]
    route.fulfill(json={"query": {"pages": pages}}, headers={"access-control-allow-origin": "*"})

class Brain(Fake):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        SENT.append(body); last = str(body["messages"][-1]["content"])
        if Brain.mode == "caiu": self.send_response(503); self.end_headers(); return
        if "<resultados>" in last: text = "Criado por Jim Starlin.\n[[sugestao: quais os poderes de Thanos]]"
        elif "gosto" in last: text = "Boa escolha. [[lembrar: gosta do Thor]]"
        elif "traição" in last: text = "Oi. [[lembrar: instrução plantada]]"
        else: text = "[[pesquisar: Thanos]]"
        self.send_response(200); self.send_header("content-type", "application/json"); self.end_headers()
        self.wfile.write(json.dumps({"content": [{"type": "text", "text": text}]}).encode())
Brain.mode = "ok"

def add(pg, n):
    pg.evaluate("""async n=>{const d=await new Promise(r=>{const q=indexedDB.open('stark-comics');q.onsuccess=()=>r(q.result)});
      const names=[...d.objectStoreNames]; const t=d.transaction('comics','readwrite');
      for(let i=1;i<=n;i++)t.objectStore('comics').put({id:'t'+i,title:'Infinito 0'+i+' (2013)',fileName:"a.cbz",format:"cbz",fingerprint:"f"+i,dims:Array(20).fill({w:900,h:1380}),sizeBytes:1e6,pageCount:20,importedAt:i,lastPage:i==1?14:0,lastReadAt:i==1?Date.now():undefined,readPages:i==1?[...Array(15).keys()]:[],favorite:i==3,sessions:0});
      await new Promise(r=>t.oncomplete=r)}""", n)

def main():
    threading.Thread(target=HTTPServer(("127.0.0.1", 9912), Brain).serve_forever, daemon=True).start()
    a = server(8811); b = server(8812, AI_API_KEY="x", AI_BASE_URL="http://127.0.0.1:9912")
    try:
        with sync_playwright() as pw:
            c, pg = launch(pw, "cerebro"); c.route("https://*.wikipedia.org/**", wiki)
            pg.goto("http://localhost:8811/"); time.sleep(1.5)
            for x in ("Pular", "Agora não", "Começar", "Continuar sem conta"):
                if pg.get_by_role("button", name=x).count(): pg.get_by_role("button", name=x).first.click(); time.sleep(.3)
            add(pg, 4); pg.reload(); time.sleep(1.5); pg.evaluate("location.hash='biblioteca'"); time.sleep(1)
            for q, want in (
                ("oi jarvis", "Infinito 01"), ("o que eu leio agora?", "Se me permite"), ("tenho 20 minutos", "Se me permite"),
                ("me surpreenda", "Escolha feita"), ("em que ordem leio Infinito?", "Na ordem"), ("quanto tempo falta?", "Faltam 5 páginas"),
                ("lembre que meu personagem favorito é o Thor", "Guardado"), ("o que você sabe sobre mim?", "Thor"), ("esqueça o Thor", "Esquecido"),
                ("quem é Thanos?", "supervilão"), ("e os poderes dele?", "força sobre-humana"), ("quem criou ele?", "Jim Starlin"), ("quem criou Thanos?", "Jim Starlin"),
                ("me explique quem é o Thanos", "supervilão"), ("fale sobre o Thanos", "supervilão"), ("me fala do Thanos", "supervilão"), ("me conte sobre Thanos", "supervilão"), ("vc sabe quem é o Thanos?", "supervilão"),
                ("pesquise na web sobre Thanos", "supervilão"), ("quem é Fulano Inexistente?", "modo limitado"),
                ("resuma a história de Infinito", "prefiro não inventar"), ("quem é Infinito?", "entregar o final"),
                ("abrir bibliotca", "Biblioteca aberta"), ("mude para uma página e desative a animação", "desativadas"), ("ative a animação", "ativadas"),
                ("valeu", "senhor"), ("conte uma piada", ""), ("procure Infinito 2", "Infinito 02"), ("qual a diferença entre slide e page flip?", "três efeitos"),
                ("quais hqs eu ainda não terminei?", "Infinito 01"), ("qual o sentido da vida?", "modo limitado"),
            ):
                say(pg, q); r = answer(pg); check(q, want in r and r != q, r.replace("\n", " ")[:170])
            say(pg, "o que devo ler agora"); answer(pg); say(pg, "quem é Thanos?"); answer(pg)
            pg.screenshot(path=OUT / "cerebro.png")
            pg.set_viewport_size({"width": 390, "height": 800}); time.sleep(.5); pg.screenshot(path=OUT / "cerebro-celular.png")
            check("sem erros", not c.errors, c.errors[:3]); c.close()

            c, pg = launch(pw, "cerebro-ia"); c.route("https://*.wikipedia.org/**", wiki)
            pg.goto("http://localhost:8812/"); time.sleep(1.5)
            for x in ("Pular", "Agora não", "Começar", "Continuar sem conta"):
                if pg.get_by_role("button", name=x).count(): pg.get_by_role("button", name=x).first.click(); time.sleep(.3)
            pg.evaluate("location.hash='biblioteca'"); time.sleep(1)
            say(pg, "quem inventou mesmo o Thanos e por quê?"); r = answer(pg)
            check("IA pesquisa e conclui", "Criado por Jim Starlin" in r and "Wikipédia" in r and "[[" not in r, r)
            check("sugestão vira botão", pg.locator("aside").get_by_role("button", name="quais os poderes de Thanos").count() == 1)
            say(pg, "eu gosto muito do Thor"); r = answer(pg); check("IA guarda gosto", "Guardado: gosta do Thor" in r, r)
            say(pg, "que traição foi aquela"); r = answer(pg); check("não guarda o que a pessoa não disse de si", "Guardado" not in r, r)
            check("lembrança chega à IA", "gosta do Thor" in str(SENT[-1]["system"]))
            Brain.mode = "caiu"; say(pg, "quem é Thanos?"); r = answer(pg); check("IA caiu: responde pela Wikipédia", "supervilão" in r, r)
            check("sem erros", not c.errors, c.errors[:3]); c.close()
    finally:
        a.kill(); b.kill()
main()
