from pathlib import Path
from sklearn.linear_model import LogisticRegression
import subprocess,json
here=Path(__file__).resolve().parent
records=[json.loads(l) for l in subprocess.check_output(['node',str(here/'thread_features.cjs')],text=True).splitlines()]
train=[r for r in records if r['id'].startswith('dev-')]
test=[r for r in records if r['id'].startswith('test-')]
clf=LogisticRegression(max_iter=1000,C=.8,class_weight='balanced',random_state=42).fit([r['x'] for r in train],[r['y'] for r in train])
print("Fitted",len(train),"remaining",len(test))
payload={'bias':round(float(clf.intercept_[0]),6),'beta':clf.coef_[0].round(6).tolist()}
print(payload)
(here.parents[1]/'data'/'implicit-lab'/'thread_model.js').write_text('// Fitted from the development split by research/implicit-lab/thread.py\nglobalThis.SG_THREAD_MODEL = '+json.dumps(payload)+';\n',encoding='utf-8')
