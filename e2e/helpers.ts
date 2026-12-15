import type { BrowserContext, Route } from '@playwright/test';
import { createHash } from 'node:crypto';

/** In-memory stand-in for the private GitHub repo, shared by both "devices". */
export class FakeGitHub {
  blobs = new Map<string, string>();
  trees = new Map<string, Record<string, string>>(); // tree sha -> path -> blob sha
  commits = new Map<string, string>(); // commit sha -> tree sha
  head: string | null = null;
  requests: string[] = [];
  private sha = (s: string) => createHash('sha1').update(s).digest('hex');
  private addBlob(text: string) {
    const sha = this.sha(`blob ${Buffer.byteLength(text)}\0${text}`);
    this.blobs.set(sha, text);
    return sha;
  }
  private files(): Record<string, string> {
    return this.head ? { ...this.trees.get(this.commits.get(this.head)!)! } : {};
  }
  /** Commits a file as another writer would (e.g. Claude adding to the inbox). */
  putFile(path: string, text: string) {
    this.head = this.commit({ ...this.files(), [path]: this.addBlob(text) });
  }
  /** Path -> text of every file at the head. */
  readAll(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.files()).map(([p, sha]) => [p, this.blobs.get(sha)!]));
  }
  private commit(files: Record<string, string>) {
    const tree = this.sha(JSON.stringify(files));
    this.trees.set(tree, files);
    const c = this.sha(tree + Math.random());
    this.commits.set(c, tree);
    return c;
  }

  async handle(route: Route) {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace('/repos/fesil03/health-data', '');
    const method = req.method();
    this.requests.push(`${method} ${path}`);
    const body = req.postData() ? JSON.parse(req.postData()!) : {};
    const json = (status: number, data: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (req.headers().authorization !== 'Bearer test-token') return json(401, { message: 'Bad credentials' });
    if (method === 'GET' && path === '') return json(200, { default_branch: 'main', private: true });
    if (method === 'GET' && path === '/git/ref/heads/main')
      return this.head ? json(200, { object: { sha: this.head } }) : json(409, { message: 'Git Repository is empty.' });
    let m;
    if (method === 'GET' && (m = /^\/git\/trees\/(\w+)$/.exec(path)))
      return json(200, {
        truncated: false,
        // m[1] is a commit or a tree sha
        tree: Object.entries(this.trees.get(this.commits.get(m[1]) ?? m[1])!).map(([p, sha]) => ({ path: p, sha, type: 'blob' }))
      });
    if (method === 'GET' && (m = /^\/git\/blobs\/(\w+)$/.exec(path)))
      return json(200, { encoding: 'base64', content: Buffer.from(this.blobs.get(m[1])!).toString('base64') });
    if (method === 'GET' && (m = /^\/git\/commits\/(\w+)$/.exec(path))) return json(200, { tree: { sha: this.commits.get(m[1]) } });
    if (method === 'PUT' && (m = /^\/contents\/(.+)$/.exec(path))) {
      const sha = this.addBlob(Buffer.from(body.content, 'base64').toString());
      this.head = this.commit({ ...this.files(), [m[1]]: sha });
      return json(201, { content: { sha } });
    }
    if (method === 'POST' && path === '/git/blobs') return json(201, { sha: this.addBlob(body.content) });
    if (method === 'POST' && path === '/git/trees') {
      const files = { ...this.trees.get(body.base_tree)! };
      for (const e of body.tree) {
        if (e.sha === null) delete files[e.path];
        else files[e.path] = e.sha;
      }
      const tree = this.sha(JSON.stringify(files));
      this.trees.set(tree, files);
      return json(201, { sha: tree });
    }
    if (method === 'POST' && path === '/git/commits') {
      const c = this.sha(body.tree + Math.random());
      this.commits.set(c, body.tree);
      return json(201, { sha: c });
    }
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      this.head = body.sha;
      return json(200, {});
    }
    return json(404, { message: `fake has no ${method} ${path}` });
  }
}

export async function device(ctx: BrowserContext, gh: FakeGitHub, outside: string[]) {
  await ctx.route('https://api.github.com/**', (r) => gh.handle(r));
  const page = await ctx.newPage();
  page.on('request', (r) => {
    const host = new URL(r.url()).host;
    if (host !== 'localhost:4173' && host !== 'api.github.com') outside.push(r.url());
  });
  return page;
}

