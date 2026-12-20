"""Rank each query's true episode ahead of its ten hardest retrieval negatives.
Coefficient signs are constrained to keep every additional match non-detrimental.
"""
import json, subprocess
from pathlib import Path
import numpy as np
from scipy.optimize import minimize
from scipy.special import expit

def train():
    path=Path(__file__).resolve()
    lines=subprocess.check_output(['node',str(path.with_suffix('.cjs'))], text=True).splitlines()
    data=[np.array(json.loads(x)) for x in lines]
    delta=np.vstack([a[:1]-a[1:] for a in data])
    def loss(w):
        v=delta@w
        return np.logaddexp(0,-v).sum()+5*w@w, -expit(-v)@delta+10*w
    fit=minimize(loss,np.zeros(delta.shape[1]),method='L-BFGS-B',jac=True,bounds=[(0,None)]*delta.shape[1])
    if not fit.success: raise ValueError(fit.message)
    # Scale the median top score to match the old ranker's units.
    old=np.median([np.max(a[:,8]+1.45*a[:,9]) for a in data])
    new=np.median([np.max(a@fit.x) for a in data])
    weights=np.round(fit.x*old/new,5).tolist()
    print('Rank queries',len(data),'coefficients',weights)
    return weights
if __name__=='__main__':
    path=Path(__file__).resolve().parents[2]/'data/implicit-lab/implicit_model.js'
    head,raw=path.read_text().split('??= ')
    model=json.loads(raw.strip().rstrip(';'))
    model['rank']=train()
    path.write_text(head+'??= '+json.dumps(model,sort_keys=True,separators=(',',':'))+';\n',encoding='utf-8')
