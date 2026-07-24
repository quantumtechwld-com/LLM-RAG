import re
content = open('/usr/local/bin/demo-engine-watchdog.sh').read()
content = content.replace('ALERT_EMAIL="contato@quantumtechwld.com"', 'ALERT_EMAIL="quantumtechwld@gmail.com"')
open('/usr/local/bin/demo-engine-watchdog.sh', 'w').write(content)
print('OK:', open('/usr/local/bin/demo-engine-watchdog.sh').readlines()[7].strip())
