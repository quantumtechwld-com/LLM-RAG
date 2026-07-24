import json
c = json.load(open('/home/deploy/demo-engine/configs/cmp/config.json'))
h = c.get('roleSecretHashes', {})
print('secretHash set:', bool(c.get('secretHash')))
print('knowledge_manager hash set:', bool(h.get('knowledge_manager')))
print('km hash prefix:', h.get('knowledge_manager', '')[:10])
