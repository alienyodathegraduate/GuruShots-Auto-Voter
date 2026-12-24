# Pune foregroundServiceType=specialUse (0x40000000) in manifestul binar; aapt vechi nu cunoaste valoarea.
import sys,struct,zipfile
src,dst=sys.argv[1],sys.argv[2]
zin=zipfile.ZipFile(src); x=bytearray(zin.read('AndroidManifest.xml'))
pos=8; ids=[]; done=0
while pos<len(x):
    t,hs,size=struct.unpack_from('<HHI',x,pos)
    if t==0x180: ids=list(struct.unpack_from('<%dI'%((size-hs)//4),x,pos+hs))
    if t==0x102:
        start,asize,count=struct.unpack_from('<HHH',x,pos+hs+8)
        for i in range(count):
            a=pos+hs+start+i*asize
            name=struct.unpack_from('<I',x,a+4)[0]
            if name<len(ids) and ids[name]==0x01010599:
                struct.pack_into('<I',x,a+16,0x40000000); done+=1
    pos+=size
assert done==1
with zipfile.ZipFile(dst,'w') as z:
    for i in zin.infolist():
        z.writestr(i, bytes(x) if i.filename=='AndroidManifest.xml' else zin.read(i))
