"""The file beside a clip, line by line, with the moment each line really changed on disk."""
import json,re,difflib,html
import os;OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'out','')
B='0-Inbox/';PW=B+'Plan Week.md';W53=B+'Plan Week - 2026-wk53.md';LOG=B+'Time Log - 2026-12.md'
T,FR='##### Thu 24','##### Fri 25'
SPEC={ # clip: (file, [(heading, groups or None)]) — None shows the whole file
'add':(PW,[(T,['Acme','Rotary'])]),'addplace':(PW,[(T,['Acme','Rotary'])]),'steps':(PW,[(T,['Acme'])]),
'waiting':(PW,[(T,['Rotary'])]),'carry':(PW,[('##### Wed 23',None),(T,['Health','BrightCo'])]),
'moveday':(PW,[(T,['Acme']),(FR,['Acme'])]),'movegroup':(PW,[(T,['Acme','Rotary']),(FR,['Acme','Rotary'])]),
'week':(PW,[(T,['Acme','Rotary']),(FR,['Acme','Rotary'])]),'focus':(PW,[(T,['Acme'])]),
'nextweek':(W53,[('##### Mon 28',None)]),'groupweek':(W53,[('##### Mon 28',None)]),
'bucketadd':(B+'Plan Week Bucket.md',[(None,['Rotary'])]),'bucketplan':(PW,[(FR,None)]),
'timer':(LOG,[('## 2026-12-24',None)]),'timesub':(LOG,[('## 2026-12-24',None)]),
'sidebyside':('1-Projects/Acme/Acme onboarding.md',None),'scissors':('1-Projects/Acme/Acme onboarding.md',None),
'newnote':('1-Projects/Acme/Launch checklist.md',None),'habits':(PW,[(T,['Health','Habit'])]),
'habitpause':(B+'Plan Week Habits.md',[('## Mind',None),('## Soul',None)]),
}
# A phone clip can take another way to the same result
PHONE={'week':(PW,[(T,['Rotary']),('##### Sat 26',['Rotary'])]),'habitpause':(B+'Plan Week Habits.md',[('## Body',None)])}
def excerpt(text,picks):
    if text is None: return ['\0This file does not exist yet']
    L=[re.sub(r'(\s~\S+)+$','',l) for l in text.rstrip('\n').split('\n')]
    if picks is None: return L
    o=[]
    for head,groups in picks:
        s=L
        if head:
            if head not in L: continue
            i=L.index(head); j=next((k for k in range(i+1,len(L)) if L[k].startswith('#')),len(L)); o.append(head); s=L[i+1:j]
        g=None
        for l in s:
            m=re.match(r'(?:[*-] |#+ )?(\w+):?$',l)
            if m: g=m[1]
            if l.strip() and (groups is None or g in groups): o.append(l)
    return o
key=lambda l:re.sub(r'(\[.\] )[A-D]\d*: ',r'\1',l)   # A1 becoming A2 is not a change worth showing
def ops(a,b):
    # day by day, so a group that moves is what moves, not the heading between
    ia=[i for i,l in enumerate(a) if l.startswith('#####')]; ib=[i for i,l in enumerate(b) if l.startswith('#####')]
    if [a[i] for i in ia]!=[b[i] for i in ib] or not ia or ia[0] or ib[0]: ia=ib=[0]
    for x0,x1,y0,y1 in zip(ia,ia[1:]+[len(a)],ib,ib[1:]+[len(b)]):
        for op,a0,a1,b0,b1 in difflib.SequenceMatcher(None,a[x0:x1],b[y0:y1],autojunk=False).get_opcodes(): yield op,a0+x0,a1+x0,b0+y0,b1+y0
def lines(name,phone=False):
    f,picks=phone and PHONE.get(name) or SPEC[name]; snaps=[]
    for s in json.load(open(OUT+name+('-phone' if phone else '')+'-dark.files.json')):
        e=excerpt(s['files'].get(f),picks)
        if not snaps or snaps[-1][1]!=e: snaps.append((round(s['t'],1),e))
    assert len(snaps)>1,name
    all=[dict(x=l,i=0,o=None,q=False) for l in snaps[0][1]]; live=list(all)
    for t,e in snaps[1:]:
        new=[]
        def after(d,items):  # keep document order: new lines go right after line d
            k=next(n for n,a in enumerate(all) if a is d)+1 if d else 0
            all[k:k]=items
        prev=None
        for op,a0,a1,b0,b1 in ops([key(d['x']) for d in live],[key(l) for l in e]):
            if op=='equal':
                for d,l in zip(live[a0:a1],e[b0:b1]):
                    if d['x']!=l:
                        d['o']=t; d['oq']=True; n=dict(x=l,i=t,o=None,q=True); after(d,[n]); d=n
                    new.append(d); prev=d
            else:
                for d in live[a0:a1]: d['o']=t; prev=d
                add=[dict(x=l,i=t,o=None,q=False) for l in e[b0:b1]]
                after(prev,add); new+=add; prev=add[-1] if add else prev
        live=new
        assert [d['x'] for d in live]==e and [d['x'] for d in all if d['o'] is None]==e,name
    return f,all
def near(all):
    # a phone shows the lines that change and what they sit under, so clip and file fit one screen
    depth=lambda l:0 if l.startswith('#') else 1+len(l)-len(l.lstrip('\t')); keep=set()
    for n,d in enumerate(all):
        if not (d['i'] or d['o'] is not None) or d['q'] or d.get('oq'): continue
        keep.add(n); at=depth(d['x'])
        for k in range(n-1,-1,-1):
            if at==0: break
            g=depth(all[k]['x'])
            if g<at or (g==at and k+1 in keep and all[k].get('oq') and all[k+1]['q']): keep.add(k); at=g
    return [d for n,d in enumerate(all) if n in keep and d['x'].strip()]
def block(name,phone=False):
    if name not in SPEC: return ''
    f,all=lines(name,phone); o=[]
    if phone: all=near(all)
    GO=1.2
    ts=sorted({d['i'] for d in all}); rows=max(sum(d['i']<=t and (d['o'] is None or d['o']+(0 if d.get('oq') else GO)>t) for d in all) for t in ts)
    for d in all:
        a=(f' data-in="{d["i"]}"' if d['i'] else '')+(f' data-out="{d["o"]}"' if d['o'] is not None else '')+(' data-quiet' if d['q'] or d.get('oq') else '')
        cls=' class="new"' if d['i'] and not d['q'] and d['o'] is None else ''
        x=d['x']; x='<i>'+x[1:]+'</i>' if x.startswith('\0') else html.escape(x,quote=False) or ' '
        o.append(f'<span{cls}{a}{" hidden" if d["o"] is not None else ""}>{x}</span>')
    return f'\n      <div class="file live {"phone" if phone else "wide"}">\n        <div class="file-name">In your vault: {f.split("/")[-1]}</div>\n        <pre style="--rows:{rows}"><code>{"".join(o)}</code></pre>\n      </div>'
if __name__=='__main__':
    for n in SPEC:
        f,a=lines(n);print('##',n,f)
        for d in a:print('  ',d['i'] or '',('→%s'%d['o']) if d['o'] is not None else '','q' if d['q'] or d.get('oq') else '',repr(d['x'])[:70])
