#!/usr/bin/env python3
"""List VS Code files that register commands, actions, menus, configuration or services but have no
file at the same path in SideX. A starting point for finding missing baseline functionality.

Usage:
  git clone --depth 1 --branch "$(cat .vscode-version)" https://github.com/microsoft/vscode.git /tmp/vscode
  python3 scripts/vscode-audit.py /tmp/vscode > vscode-audit.txt

The comparison is by file path, so a feature SideX implemented under another file name is reported as
missing (false positive), and a file that exists but is only partly ported is not reported at all.
Review the output by hand. Ids shown are the first few command or action ids found in the file.
Node/electron-only files and tests are skipped.
"""
import os,re,sys,collections
V=sys.argv[1]; S=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','packages')
maps=[('src/vs/workbench','workbench/src'),('src/vs/editor','editor/src'),('src/vs/platform','platform/src')]
pat=re.compile(r'registerAction2|registerEditorAction|registerEditorCommand|CommandsRegistry\.registerCommand|MenuRegistry\.appendMenuItem|registerEditorContribution|registerSingleton|registerConfiguration')
idpat=re.compile(r"id:\s*['\"]([\w.\-]+\.[\w.\-]+)['\"]")
out=collections.defaultdict(list)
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
