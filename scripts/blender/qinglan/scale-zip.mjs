import { rescaleAssembly } from './scale-project.mjs'
import { compilePublishedProjectBytes, decodePublishedProject } from '@/lib/publishedProject'
import { projectReferenceIssues } from '@/lib/projectDependencies'
import { createProjectPackage, readProjectPackage, projectResources } from '@/lib/portableProject'
import { gunzipSync } from 'fflate'

export async function createCopy(encoded, factor, label) {
  const packed = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
  const original = readProjectPackage(gunzipSync(packed))
  const project = rescaleAssembly(decodePublishedProject(original.snapshot.slice().buffer), factor)
  const bin = compilePublishedProjectBytes({
    ...project,
    id: crypto.randomUUID(),
    kind: 'project',
    name: project.name + ' · ' + label,
    scene: project.boards[0].scene,
    folderId: null,
    tags: [],
    templateId: null,
    draftRevision: null,
    publishedHash: null,
    createdAt: '',
    updatedAt: '',
    publishedSlug: null,
    settings: project.projectSettings,
    mode: 'editor',
  })
  const ready = decodePublishedProject(bin.slice().buffer)
  const assets = new Map(
    original.entries.map(({ url, file }) => [url, new File([original.files[file]], file)]),
  )
  const { resources, remoteCount } = projectResources(ready)
  if (remoteCount || resources.some((ref) => !assets.has(ref.url)) || projectReferenceIssues(ready).length) {
    throw Error('有素材或交互引用未通过校验。')
  }
  const result = await createProjectPackage(bin, 'editor', { replacements: assets })
  const checked = readProjectPackage(result)
  if (checked.mode !== 'editor' || checked.entries.length !== original.entries.length) {
    throw Error('校准后的素材清单与原工程不符。')
  }
  return result
}
