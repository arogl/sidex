#!/usr/bin/env python3
"""List VS Code files that register commands, actions, menus, configuration or services but have no
file at the same path in SideX. A starting point for finding missing baseline functionality.

Usage:
  git clone --depth 1 --branch "$(cat .vscode-version)" https://github.com/microsoft/vscode.git /tmp/vscode
  python3 scripts/vscode-audit.py /tmp/vscode > vscode-audit.txt
  python3 scripts/vscode-audit.py /tmp/vscode --duplicates > vscode-duplicates.txt

With --duplicates the script runs the reverse check instead: it looks at SideX files that have no file at
the same path in VS Code (stand-ins and replacements) and reports every command, action, view, timeline,
editor or provider id they register that VS Code itself (workbench source or a built-in extension's
package.json) also registers. Two implementations of one id compete at runtime, so when porting a feature
delete the SideX stand-in in the same PR. Files under contrib/sidexChat are skipped (a deliberate
replacement). Review the output by hand: some overlaps are intended, for example SideX commands that
override a Node-only upstream command.

The comparison is by file path, so a feature SideX implemented under another file name is reported as
missing (false positive), and a file that exists but is only partly ported is not reported at all.
Review the output by hand. Ids shown are the first few command or action ids found in the file.
Node/electron-only files and tests are skipped.
"""
import os,re,sys,collections
V=sys.argv[1]; DUP='--duplicates' in sys.argv; S=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','packages')
maps=[('src/vs/workbench','workbench/src'),('src/vs/editor','editor/src'),('src/vs/platform','platform/src')]
pat=re.compile(r'registerAction2|registerEditorAction|registerEditorCommand|CommandsRegistry\.registerCommand|MenuRegistry\.appendMenuItem|registerEditorContribution|registerSingleton|registerConfiguration')
idpat=re.compile(r"id:\s*['\"]([\w.\-]+\.[\w.\-]+)['\"]")
out=collections.defaultdict(list)
def duplicates():
    q=re.compile(r"['\"]([A-Za-z][\w\-]*(?:[.:][\w\-]+)+)['\"]")
    reg=re.compile(r"(?:\bid|\bviewType|registerCommand\(|registerAction2|ID\s*=)\s*[:=(]?\s*['\"]([A-Za-z][\w\-]*(?:[.:][\w\-]+)+)['\"]|registerCommand\(\s*['\"]([\w.\-:]+)['\"]")
    up={}
    roots=[os.path.join(V,'src/vs'),os.path.join(V,'extensions')]
    for root in roots:
        for r,_,fs in os.walk(root):
            if '/test' in r or 'node_modules' in r: continue
            for f in fs:
                if not (f.endswith('.ts') and '.test.' not in f or f=='package.json'): continue
                p=os.path.join(r,f)
                for tok in set(q.findall(open(p,errors='ignore').read())): up.setdefault(tok,os.path.relpath(p,V))
    found=0
    for src,dst in maps:
        base=os.path.join(S,dst)
        for r,_,fs in os.walk(base):
            if '/test' in r or 'contrib/sidexChat' in r: continue
            for f in fs:
                if not f.endswith('.ts') or '.test.' in f: continue
                p=os.path.join(r,f); rel=os.path.relpath(p,base)
                if os.path.exists(os.path.join(V,src,rel)): continue
                ids=set()
                for m in reg.finditer(open(p,errors='ignore').read()): ids.add(m.group(1) or m.group(2))
                hits=[(i,up[i]) for i in sorted(ids) if i in up]
                if hits:
                    found+=1; print(dst.split('/')[0]+'/src/'+rel)
                    for i,u in hits: print('   ',i,'<=',u)
    print('#',found,'SideX-only files share ids with VS Code')
if DUP:
    duplicates(); sys.exit(0)
for src,dst in maps:
    for r,_,fs in os.walk(os.path.join(V,src)):
        if '/test' in r or '/electron-' in r or r.endswith('node') or '/node/' in r or '/electron' in r: continue
        for f in fs:
            if not f.endswith('.ts') or f.endswith('.d.ts') or '.test.' in f: continue
            p=os.path.join(r,f); rel=os.path.relpath(p,os.path.join(V,src))
            if os.path.exists(os.path.join(S,dst,rel)): continue
            t=open(p,errors='ignore').read()
            if not pat.search(t): continue
            ids=sorted(set(idpat.findall(t)))[:6]
            out[src.split('/')[-1]+'/'+'/'.join(rel.split('/')[:2])].append((rel,ids))
for k in sorted(out):
    print('##',k,len(out[k]))
    for rel,ids in out[k]: print('  ',rel,' '.join(ids))
