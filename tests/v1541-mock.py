# Scripted [OI]-compatible server for the v1.54.1 custom system prompt tests (port 4012).
# Records the system message of every request so the test can check what the app actually sent.
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
HITS = []
def sse(chunks):
    return ''.join('data: ' + json.dumps(c) + '\n\n' for c in chunks) + 'data: [DONE]\n\n'
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, body, ct='application/json'):
        b = body.encode(); self.send_response(code); self.send_header('Content-Type', ct); self.send_header('Content-Length', str(len(b))); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(b)
    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Headers', '*'), ('Access-Control-Allow-Methods', '*')):
            self.send_header(k, v)
        self.end_headers()
    def do_GET(self):
        if self.path.startswith('/stats'): return self._send(200, json.dumps(HITS))
        if self.path.startswith('/reset'): HITS.clear(); return self._send(200, '[]')
        self._send(200, json.dumps({'data': [{'id': 'mock-a'}]}))
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); body = json.loads(self.rfile.read(n) or b'{}')
        msgs = body.get('messages', [])
        sysm = '\n'.join(str(m.get('content')) for m in msgs if m.get('role') == 'system')
        HITS.append({'sys': sysm, 'count': len(msgs)})
        ch = [{'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': 'Mock ok'}, 'finish_reason': None}]},
              {'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]},
              {'choices': [], 'usage': {'prompt_tokens': 10, 'completion_tokens': 5}}]
        self._send(200, sse(ch), 'text/event-stream')
ThreadingHTTPServer(('127.0.0.1', 4012), H).serve_forever()
