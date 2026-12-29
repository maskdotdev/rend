/** The start of a page: the bytes behind the text that html_embed in tools/export/projects/src/html_text.blood wrote, with
 *  a few zeros after them. Every page repeats this function as it is, so it is short. It checks nothing, because the
 *  program that it opens ends in a checksum of its own. */
export const open = text=>{const d=[],b=[]
for(const x of text){let c=x.charCodeAt()
if(c<128)d.push(c-(c<11?9:c<60?30:31))
else if(c<2048)c-=c<1536?160:192,d.push(96+c/116|0,c%116)
else c-=c<55296?8304:10352,d.push(112+c/13456|0,(c/116|0)%116,c%116)}
for(let i=0;i<d.length;i+=7){let v=0,p=2**40
for(let j=0;j<7;)v=v*116+(d[i+j++]|0)
for(;p>=1;p/=256)b.push(v/p&255)}
return Uint8Array.from(b)}
