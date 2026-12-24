import type {Excerpt} from '../../companion-core/server/excerpts'
export function parseReference(path:string){
  const match=/^\/excerpt\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/([\w.:-]+(?:,[\w.:-]+){0,49})$/.exec(path)
  if(!match)return null
  const lines=match[2].split(',')
  if(new Set(lines).size!==lines.length||lines.some(id=>id.length>200))return null
  return {id:match[1],lines}
}
export function reference(record:Excerpt){
  const path='/excerpt/'+record.id+'/'+record.lines.map(l=>l.id).join(',')
  if(!parseReference(path))throw Error('无法创建引用')
  return 'codex://plugins/duetsub/app/duetsub_workspace?path='+encodeURIComponent(path)
}
