import re

c = open('/etc/nginx/nginx.conf').read()

# Remove any broken limit_req_zone lines
c = re.sub(r'\s+limit_req_zone[^\n]+\n', '\n', c)

# Insert correct line after 'http {'
c = c.replace('http {\n', 'http {\n    limit_req_zone $binary_remote_addr zone=demo_api:10m rate=30r/m;\n', 1)

open('/etc/nginx/nginx.conf', 'w').write(c)
print('nginx.conf updated')
