"""Testes da API de contas, nuvem e amigos.

Uso: npm run build && python3 tests/api.py
Com DATABASE_URL e S3_* no ambiente, testa contra PostgreSQL e S3; sem eles, contra o banco e a pasta embutidos.
Precisa de: pip install requests aiosmtpd
"""
import hashlib, io, json, os, re, shutil, subprocess, sys, tempfile, time, zipfile
from pathlib import Path

import requests
from aiosmtpd.controller import Controller

ROOT = Path(__file__).resolve().parent.parent
PART = 8 * 1024 * 1024
DAY = 86_400_000
failures = []
MAILS = []


def check(name, ok, extra=""):
    print(("  ok    " if ok else "  FALHA ") + name + (f"  [{extra}]" if extra or not ok else ""))
    if not ok:
        failures.append(name)


class Inbox:
    async def handle_DATA(self, server, session, envelope):
        import email, email.policy
        MAILS.append((envelope.rcpt_tos, email.message_from_bytes(envelope.content, policy=email.policy.default).get_content()))
        return "250 OK"


class Client:
    def __init__(self, base):
        self.base, self.s, self.rev = base, requests.Session(), 0

    def __call__(self, method, path, body=None, raw=None, **headers):
        kw = {"data": raw} if raw is not None else {"json": body} if body is not None else {}
        return self.s.request(method, f"{self.base}/api/{path}", headers={k.replace("_", "-"): v for k, v in headers.items()}, **kw)

    def sync(self, comics=(), sessions=(), **k):
        r = self("POST", "sync", {"since": self.rev, "tz": "America/Sao_Paulo", "comics": list(comics), "sessions": list(sessions), **k})
        if r.ok:
            self.rev = r.json()["rev"]
        return r


now = lambda: int(time.time() * 1000)


def comic(i, **k):
    return {"id": f"hq{i:04}", "fingerprint": f"{i:032x}", "title": f"Série Teste {i:02}", "titleAt": 1, "fileName": f"s{i}.cbz", "format": "cbz", "pageCount": 30, "dims": [{"w": 900, "h": 1380}] * 30, "sizeBytes": 1000, "importedAt": now() - DAY, "favorite": False, "favoriteAt": 0, "epoch": 0, "lastPage": 0, "readPages": [], "metaAt": 0, **k}


def session(i, c, ago_h, minutes, pages, **k):
    t = now() - int(ago_h * 3_600_000)
    return {"id": f"ses{i:05}", "comicId": f"hq{c:04}", "title": f"Série Teste {c:02}", "startedAt": t, "endedAt": t + minutes * 60_000, "activeMs": minutes * 60_000, "pagesRead": pages, "fromPage": 0, "toPage": pages - 1, **k}


def pack(size):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("1.jpg", os.urandom(size))
    return b.getvalue()


def split(data):
    parts = [data[i:i + PART] for i in range(0, len(data), PART)]
    hashes = [hashlib.sha256(p).hexdigest() for p in parts]
    return parts, hashes, hashlib.sha256("".join(hashes).encode()).hexdigest()


def signature_ok(method, link, env):
    """Refaz a assinatura com o botocore, no mesmo instante, e compara."""
    from urllib.parse import parse_qsl, urlsplit, urlunsplit
    from botocore.auth import S3SigV4QueryAuth
    from botocore.awsrequest import AWSRequest
    from botocore.credentials import Credentials
    u = urlsplit(link)
    q = dict(parse_qsl(u.query, keep_blank_values=True))
    base = urlunsplit(u._replace(query="&".join(p for p in u.query.split("&") if not p.startswith("X-Amz-"))))
    auth = S3SigV4QueryAuth(Credentials(env["S3_ACCESS_KEY_ID"], env["S3_SECRET_ACCESS_KEY"]), "s3", env["S3_REGION"], int(q["X-Amz-Expires"]))
    req = AWSRequest(method, base)
    req.context["timestamp"] = q["X-Amz-Date"]
    auth._modify_request_before_signing(req)
    sts = auth.string_to_sign(req, auth.canonical_request(req))
    return auth.signature(sts, req) == q["X-Amz-Signature"]


def main():
    data = tempfile.mkdtemp()
    smtp = Controller(Inbox(), hostname="127.0.0.1", port=2525)
    smtp.start()
    port = 8820
    env = {**os.environ, "PORT": str(port), "DATA_DIR": data, "SMTP_URL": "smtp://avisos%40stark.test:x@127.0.0.1:2525?ignoreTLS=true".replace("avisos%40stark.test:x@", ""), "MAIL_FROM": "a@stark.test", "PUBLIC_URL": "https://meu.app", "STORAGE_QUOTA_MB": "40", "MAX_FILE_MB": "30"}

    def start():
        p = subprocess.Popen(["node", "dist-server/index.mjs"], cwd=ROOT, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for _ in range(100):
            try:
                requests.get(f"http://127.0.0.1:{port}/api/config", timeout=1); break
            except Exception:
                time.sleep(0.2)
        return p

    srv = start()
    B = f"http://127.0.0.1:{port}"
    ana, bia, caio, anon = (Client(B) for _ in range(4))
    try:
        print("Contas")
        tag = os.urandom(3).hex()
        A, Bn, Cn = f"ana.{tag}", f"bia.{tag}", f"caio_{tag}"
        reg = lambda c, u, **k: c("POST", "auth/cadastro", {"username": u, "email": f"{u}@teste.com", "displayName": u.split(".")[0].title(), "password": "senha-forte-1", **k})
        r = reg(ana, A)
        check("cadastro", r.status_code == 200 and r.json()["me"]["username"] == A, r.text[:80])
        ck = r.headers["set-cookie"]
        check("cookie HttpOnly e SameSite", "HttpOnly" in ck and "SameSite=Lax" in ck)
        check("resposta sem senha nem hash", "scrypt" not in r.text and "password" not in r.text)
        check("perfil privado por padrão", r.json()["me"]["privacy"]["profile"] == "ninguem" and not r.json()["me"]["privacy"]["titles"])
        check("nome de usuário repetido", reg(anon, A.upper(), email="x@y.com").status_code == 409)
        check("e-mail repetido", reg(anon, "outro." + tag, email=f"{A}@TESTE.com").status_code == 409)
        check("senha curta", reg(anon, "curta." + tag, password="123").status_code == 400)
        check("nome inválido", reg(anon, "Á b").status_code == 400)
        reg(bia, Bn); reg(caio, Cn)
        check("sem conta: 401", anon("GET", "eu").status_code == 401)
        check("senha errada: 401", anon("POST", "auth/entrar", {"login": A, "password": "errada-demais"}).status_code == 401)
        ana2 = Client(B)
        check("login por @ em outro aparelho", ana2("POST", "auth/entrar", {"login": "@" + A, "password": "senha-forte-1"}).ok)
        check("dois aparelhos na lista", len(ana("GET", "eu/aparelhos").json()["devices"]) == 2)
        check("outra origem: 403", ana("PATCH", "eu", {"bio": "x"}, origin="https://mal.com").status_code == 403)
        r = ana("PATCH", "eu", {"displayName": "Ana Lima", "bio": "Fã de sagas <b>longas</b>"})
        check("editar perfil", r.json()["me"]["displayName"] == "Ana Lima")
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 500
        check("foto de perfil", ana("PUT", "eu/avatar", raw=png).ok and bia("GET", f"leitores/{A}/avatar").content == png)
        check("foto inválida recusada", ana("PUT", "eu/avatar", raw=b"<svg onload=alert(1)>").status_code == 400)
        check("esqueci: mesma resposta para e-mail inexistente", anon("POST", "auth/esqueci", {"email": "nada@x.com"}).ok)
        anon("POST", "auth/esqueci", {"email": f"{Bn}@teste.com"}); time.sleep(1)
        link = re.search(r"https://meu\.app/#senha-([\w-]+)", MAILS[-1][1]) if MAILS else None
        check("e-mail com link para o endereço configurado", len(MAILS) == 1 and bool(link))
        r = Client(B)("POST", "auth/nova-senha", {"token": link[1], "password": "senha-nova-22"})
        check("nova senha", r.ok)
        check("sessões antigas caem", bia("GET", "eu").status_code == 401)
        check("link vale uma vez", anon("POST", "auth/nova-senha", {"token": link[1], "password": "senha-nova-33"}).status_code == 400)
        check("entra com a nova senha", bia("POST", "auth/entrar", {"login": Bn, "password": "senha-nova-22"}).ok)

        print("Sincronização")
        c1 = comic(1, readPages=[0, 1, 2], lastPage=2, lastReadAt=now() - 5000)
        check("envia uma HQ", ana.sync([c1], [session(1, 1, 2, 10, 3)]).ok)
        r = ana2.sync().json()
        check("chega ao outro aparelho", r["comics"][0]["readPages"] == [0, 1, 2] and len(r["sessions"]) == 1)
        ana.sync([{**c1, "readPages": [0, 1, 2, 3], "lastPage": 3, "lastReadAt": now() - 3000, "title": "Nome novo", "titleAt": 5}])
        ana2.rev = 0
        r = ana2.sync([{**c1, "readPages": [0, 7, 8], "lastPage": 8, "lastReadAt": now() - 1000, "favorite": True, "favoriteAt": 9}]).json()["comics"][0]
        check("aparelhos divergentes são combinados", r["readPages"] == [0, 1, 2, 3, 7, 8] and r["lastPage"] == 8 and r["title"] == "Nome novo" and r["favorite"], r["readPages"])
        r = ana.sync([{**c1, "epoch": 50, "readPages": [], "lastPage": 0, "lastReadAt": None}]).json()["comics"][0]
        check("reiniciar vence o progresso antigo", r["readPages"] == [] and r["lastPage"] == 0)
        check("nada muda, nada volta", ana.sync().json()["comics"] == [])
        r = ana.sync(settings={"theme": "oled"}, settingsAt=100).json()
        check("ajustes: o mais recente vence", ana2.sync(settings={"theme": "x"}, settingsAt=50).json()["settings"] == {"theme": "oled"})
        check("tempo impossível é cortado", max(s["activeMs"] for s in ana.sync([], [{**session(90, 1, 1, 5, 3), "activeMs": 9e9}]).json()["sessions"]) <= 300_000)
        check("dados malformados: 400", ana.sync([{"id": "x"}]).status_code == 400)
        check("conta alheia não vê nada", bia.sync().json()["comics"] == [])

        print("Arquivos na nuvem")
        blob = pack(18 * 1024 * 1024)
        parts, hs, tree = split(blob)
        begin = lambda c, cid="hq0001", h=tree, n=len(blob): c("POST", f"hqs/{cid}/envio", {"hash": h, "bytes": n, "format": "cbz"})
        r = begin(ana).json()
        up, DIRECT = r["uploadId"], bool(r.get("direct"))
        print("  modo:", "direto ao armazenamento" if DIRECT else "pelo servidor")
        def put(c, u, n, d=None, h=None):
            d = d if d is not None else parts[n - 1]
            if not DIRECT:
                return c("PUT", f"envios/{u}/{n}", raw=d, x_part_hash=h or hs[n - 1])
            r = c("POST", f"envios/{u}/{n}/link", {})
            return requests.put(r.json()["url"], data=d) if r.ok else r
        end = lambda c, u, cid, hh=None: c("POST", f"envios/{u}/concluir", {"comicId": cid, **({"hashes": hh or hs} if DIRECT else {})})
        check("parte 1", put(ana, up, 1).ok)
        if DIRECT:
            put(ana, up, 2, parts[1][:-1])
            check("parte incompleta não conta como recebida", begin(ana).json()["received"] == [1])
            check("não conclui com parte incompleta", end(ana, up, "hq0001").status_code == 409)
            link = ana("POST", f"envios/{up}/3/link", {}).json()["url"]
            check("assinatura confere com a do SDK oficial", signature_ok("PUT", link, env))
            check("sem as chaves no endereço", env["S3_SECRET_ACCESS_KEY"] not in link)
        else:
            check("parte corrompida: recusada", put(ana, up, 2, parts[1][:-1] + b"?").status_code == 422)
        check("outra conta não mexe no envio", put(bia, up, 2).status_code == 404)
        srv.terminate(); srv.wait(); srv = start()
        r = begin(ana).json()
        check("retoma depois de o servidor reiniciar", r["uploadId"] == up and r["received"] == [1], r)
        put(ana, up, 2); put(ana, up, 3)
        r = end(ana, up, "hq0001")
        check("conclui", r.ok, r.text[:120])
        got = b"".join(ana2("GET", f"hqs/hq0001/arquivo?parte={i}").content for i in range(1, len(parts) + 1))
        check("baixa idêntico em outro aparelho", got == blob, len(got))
        lk = ana("GET", "hqs/hq0001/link").json()["url"]
        check("endereço de leitura", (requests.get(lk, headers={"Range": "bytes=0-99"}).content == blob[:100]) if DIRECT else lk is None)
        check("outra conta não recebe o endereço", bia("GET", "hqs/hq0001/link").status_code == 404 and anon("GET", "hqs/hq0001/link").status_code == 401)
        check("outra conta: 404", bia("GET", "hqs/hq0001/arquivo").status_code == 404)
        check("sem conta: 401", anon("GET", "hqs/hq0001/arquivo").status_code == 401)
        ana.sync([comic(2)])
        r = begin(ana, "hq0002").json()
        check("duplicado por hash não é reenviado", r.get("duplicate") is True)
        u = ana("GET", "eu").json()["me"]["usage"]
        check("duplicado não gasta espaço em dobro", u["used"] == len(blob), u)
        bia.sync([comic(3)])
        check("hash igual em outra conta não dá acesso", "uploadId" in begin(bia, "hq0003").json())
        big = begin(ana, "hq0002", "a" * 64, 25 * 1024 * 1024)
        check("cota da conta", big.status_code == 413 and big.json()["code"] == "cota", big.text[:90])
        check("limite por arquivo", begin(ana, "hq0002", "b" * 64, 31 * 1024 * 1024).json().get("code") == "arquivo")
        t = b"MZ" + os.urandom(100); tp, th, tt = split(t)
        u2 = begin(ana, "hq0002", tt, len(t)).json()["uploadId"]
        r = put(ana, u2, 1, t, th[0])
        check("só aceita quadrinhos", (end(ana, u2, "hq0002", th) if DIRECT else r).status_code == 415)
        check("capa", ana("PUT", "hqs/hq0001/capa", raw=png).ok and ana2("GET", "hqs/hq0001/capa").content == png and bia("GET", "hqs/hq0001/capa").status_code == 404)
        ana.sync([{**comic(1), "deleted": True}])
        check("excluir uma mantém o arquivo da outra", len(ana("GET", "hqs/hq0002/arquivo?parte=1").content) == PART)
        ana.sync([{**comic(2), "deleted": True}])
        check("excluir a última libera o espaço", ana("GET", "eu").json()["me"]["usage"]["used"] == 0)
        ana.sync([comic(1, title="Fantasma", titleAt=now())])
        check("exclusão não é desfeita por aparelho atrasado", all(c["deleted"] for c in ana2.sync().json()["comics"] if c["id"] in ("hq0001", "hq0002")))

        print("Amigos e privacidade")
        check("busca só pelo @ exato", bia("GET", f"leitores?u={A}").ok and bia("GET", f"leitores?u={A[:4]}").status_code == 404)
        check("pedido", bia("POST", "amigos", {"username": A}).json()["relation"] == "enviada")
        check("quem pediu não pode aceitar", bia("POST", f"amigos/{A}/aceitar").status_code == 404)
        n = ana("GET", "notificacoes").json()["notifications"]
        check("notificação do pedido", n[0]["kind"] == "pedido" and n[0]["actor"]["username"] == Bn)
        check("aceitar", ana("POST", f"amigos/{Bn}/aceitar").json()["relation"] == "amigos")
        check("quem pediu é avisado", bia("GET", "notificacoes").json()["notifications"][0]["kind"] == "aceito")
        p = bia("GET", f"leitores/{A}").json()["profile"]
        check("perfil privado mostra só o cartão", p["limited"] and "stats" not in p and "bio" not in p, list(p))
        ana.sync([comic(10, finishedAt=now() - 60000, lastReadAt=now())], [session(100 + i, 10, 3 + 24 * i, 40, 60) for i in range(3)])
        check("sem autorização, nada no feed", bia("GET", "feed").json()["activities"] == [])
        ana("PATCH", "eu", {"privacy": {"profile": "amigos", "stats": True, "finished": True, "milestones": True, "achievements": True}})
        ana.sync([comic(11, title="Título Secreto", titleAt=5, finishedAt=now() - 1000, lastReadAt=now(), readPages=list(range(30)))], [session(200, 11, 1, 30, 400, finished=True)])
        f = bia("GET", "feed").json()["activities"]
        kinds = {a["kind"] for a in f}
        check("atividades autorizadas chegam", {"concluiu", "marca"} <= kinds, kinds)
        check("sem título, por padrão", "Título Secreto" not in json.dumps(f, ensure_ascii=False))
        p = bia("GET", f"leitores/{A}").json()["profile"]
        check("estatísticas reais no perfil", p["stats"]["pages"] == 3 + 3 + 180 + 400, p["stats"])
        check("motivo de saga sem título", "Série Teste" not in json.dumps(p, ensure_ascii=False))
        check("marco notifica o amigo", any(x["kind"] == "marco" for x in bia("GET", "notificacoes").json()["notifications"]))
        ana("PATCH", "eu", {"privacy": {"titles": True}})
        check("título aparece quando autorizado", "Título Secreto" in json.dumps(bia("GET", "feed").json(), ensure_ascii=False))
        fid = next(a["id"] for a in f if a["kind"] == "concluiu")
        check("reagir", bia("PUT", f"feed/{fid}/reacao", {"kind": "fogo"}).ok and ana("GET", "feed").json()["activities"] and any(a["reactions"].get("fogo") == 1 for a in ana("GET", "feed").json()["activities"]))
        check("quem não é amigo não vê nem reage", caio("GET", "feed").json()["activities"] == [] and caio("PUT", f"feed/{fid}/reacao", {"kind": "fogo"}).status_code == 404)
        check("quem não é amigo vê só o cartão", caio("GET", f"leitores/{A}").json()["profile"]["limited"])
        ana("PATCH", "eu", {"privacy": {"finished": False}})
        check("retirar a autorização esconde o que já saiu", "concluiu" not in {a["kind"] for a in bia("GET", "feed").json()["activities"]})
        import datetime as dt
        d = dt.datetime.fromtimestamp((now() - 3_600_000) / 1000, dt.timezone(dt.timedelta(hours=-3))).date()
        week = str(d - dt.timedelta(days=d.weekday()))
        check("publicar retrospectiva", ana("PUT", f"retrospectivas/{week}", {"fields": ["paginas", "tempo"]}).ok)
        rc = next(a for a in bia("GET", "feed").json()["activities"] if a["kind"] == "recap")["recap"]
        check("só os campos escolhidos, calculados no servidor", [v["id"] for v in rc["values"]] == ["tempo", "paginas"], rc["values"])
        check("semana sem leitura não publica", ana("PUT", "retrospectivas/2020-01-06", {"fields": ["paginas"]}).status_code == 400)
        ana("PATCH", "eu", {"privacy": {"searchable": False}})
        check("fora da busca", caio("GET", f"leitores?u={A}").status_code == 404 and bia("GET", f"leitores/{A}").ok)
        check("denunciar", bia("POST", "denuncias", {"username": Cn, "reason": "Spam"}).ok)
        check("bloquear", ana("PUT", f"bloqueios/{Bn}").ok and bia("GET", f"leitores/{A}").status_code == 404 and bia("GET", "amigos").json()["friends"] == [] and bia("GET", "feed").json()["activities"] == [])
        check("desbloquear não refaz a amizade", ana("DELETE", f"bloqueios/{Bn}").ok and ana("GET", "amigos").json()["friends"] == [])

        print("Dados pessoais")
        ex = ana("GET", "eu/dados").json()
        check("exportação completa, sem segredos", len(ex["quadrinhos"]) == 2 and len(ex["sessoes"]) >= 5 and "scrypt" not in json.dumps(ex))
        check("limpar histórico vale para todos os aparelhos", ana.sync(clearHistoryAt=now()).ok and ana2.sync().json()["historyClearedAt"] > 0 and ana("GET", "eu/dados").json()["sessoes"] == [])
        check("excluir conta exige a senha", ana("DELETE", "eu", {"current": "errada"}).status_code == 403)
        u3 = begin(ana, "hq0010").json()["uploadId"]
        for i in range(1, 4): put(ana, u3, i)
        end(ana, u3, "hq0010")
        check("excluir conta", ana("DELETE", "eu", {"current": "senha-forte-1"}).ok and ana2("GET", "eu").status_code == 401 and caio("GET", f"leitores?u={A}").status_code == 404)
        if not env.get("S3_BUCKET"):
            left = [p for p in Path(data, "objetos").rglob("*") if p.is_file()]
            check("nenhum arquivo sobra", not left, left)
        codes = [Client(B)("POST", "auth/entrar", {"login": Cn, "password": "chute-errado"}).status_code for _ in range(10)]
        check("força bruta é barrada", 429 in codes, codes)
    finally:
        srv.terminate()
        log = srv.communicate(timeout=10)[0]
        smtp.stop()
        shutil.rmtree(data, ignore_errors=True)
    errs = [l for l in log.splitlines() if ":" in l and ("Error" in l or "error" in l)]
    check("sem erros no servidor", not errs, errs[:4])
    print(log.splitlines()[-3:] if failures else "")
    print("TUDO CERTO" if not failures else f"{len(failures)} FALHA(S): {'; '.join(failures)}")
    sys.exit(bool(failures))


main()
