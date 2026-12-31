"""Local-only Ollama adapter; no commercial API calls."""
import json, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
ROOT = Path(__file__).resolve().parent
class Handler(BaseHTTPRequestHandler):
    def send(self, code, body, mime):
        self.send_response(code); self.send_header("Content-Type",mime); self.send_header("Content-Length",str(len(body))); self.send_header("Cache-Control","no-store"); self.end_headers(); self.wfile.write(body)
    def reply(self, code, data):
        self.send(code,json.dumps(data).encode(),"application/json")
    def do_GET(self):
        files={"/":("index.html","text/html; charset=utf-8"),"/theme.css":("theme.css","text/css")}
        if self.path not in files: return self.reply(404,{"error":"Not found"})
        name,mime=files[self.path]; self.send(200,(ROOT/name).read_bytes(),mime)
    def do_POST(self):
        if self.path!="/api/generate": return self.reply(404,{"error":"Not found"})
        if self.headers.get("Origin")!="http://127.0.0.1:8765": return self.reply(403,{"error":"Local origin required"})
        try:
            n=int(self.headers.get("Content-Length",0))
            if not 0<n<=200000: return self.reply(413,{"error":"Prompt too large"})
            d=json.loads(self.rfile.read(n)); model=d["model"]; prompt=d["prompt"]
            if not isinstance(model,str) or not isinstance(prompt,str) or not model or len(model)>128 or len(prompt)>100000: raise ValueError("Invalid input")
            payload=json.dumps({"model":model,"prompt":prompt,"stream":False,"options":{"num_predict":1200}}).encode()
            req=urllib.request.Request("http://127.0.0.1:11434/api/generate",data=payload,headers={"Content-Type":"application/json"})
            with urllib.request.urlopen(req,timeout=240) as r: result=json.load(r)
            self.reply(200,{"response":result["response"]})
        except (ValueError,KeyError,TypeError): self.reply(400,{"error":"Invalid model or prompt"})
        except (OSError,urllib.error.URLError): self.reply(502,{"error":"Ollama unavailable or model not downloaded."})
if __name__=="__main__":
    print("Open http://127.0.0.1:8765")
    ThreadingHTTPServer(("127.0.0.1",8765),Handler).serve_forever()
