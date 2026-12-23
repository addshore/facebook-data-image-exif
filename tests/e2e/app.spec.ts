import { test, expect } from '@playwright/test'
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, configure } from '@zip.js/zip.js'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { readMetadata } from '../../src/metadata'
import { planExport } from '../../src/core'

configure({useWebWorkers:false})
const fixture=resolve('facebook-example')
type Example={path:string;bytes:Uint8Array}
async function examples():Promise<Example[]>{
  const result:Example[]=[]
  const walk=async(dir:string)=>{
    for(const entry of await readdir(dir,{withFileTypes:true})){
      const path=join(dir,entry.name)
      if(entry.isDirectory())await walk(path)
      else result.push({path:relative(fixture,path).replaceAll('\\','/'),bytes:new Uint8Array(await readFile(path))})
    }
  }
  await walk(fixture)
  return result
}
async function makeZip(files:Example[], wrapper=''){
  const writer=new ZipWriter(new BlobWriter('application/zip'),{useWebWorkers:false})
  for(const file of files)await writer.add(wrapper+file.path,new Uint8ArrayReader(file.bytes))
  return Buffer.from(await (await writer.close()).arrayBuffer())
}
test('offline browser restores all four real photos, previews changes, dry-runs and exports ZIP',async({page})=>{
  const files=await examples()
  const expected=await planExport(files.map(f=>({path:f.path,read:async()=>f.bytes})),{timeZone:'UTC'})
  const leaked:string[]=[];const errors:string[]=[]
  page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith('http://127.0.0.1:4173/'))leaked.push(r.url())})
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto('http://127.0.0.1:4173/')
  await expect(page.getByRole('heading',{name:'Choose your Facebook export'})).toBeVisible()
  await page.screenshot({path:'test-results/01-select.png',timeout:5000})
  await page.getByTestId('zip-input').setInputFiles({name:'facebook-export.zip',mimeType:'application/zip',buffer:await makeZip(files,'facebook-export/')})
  await expect(page.getByRole('heading',{name:'Review your export.'})).toBeVisible()
  await expect(page.getByText('Ready to restore')).toBeVisible()
  await expect(page.getByRole('button',{name:'Restore 4 photos'})).toBeEnabled()
  await page.screenshot({path:'test-results/03-review.png',fullPage:true,timeout:5000})
  await page.getByRole('button',{name:'Advanced options'}).click()
  await page.locator('#zone').selectOption('UTC')
  await page.getByRole('button',{name:'Apply timezone'}).click()
  await expect(page.getByRole('button',{name:'Restore 4 photos'})).toBeEnabled()
  await page.getByRole('button',{name:'View 4 files and metadata'}).click()
  await page.getByRole('button',{name:'Details'}).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(page.getByRole('columnheader',{name:'Current'})).toBeVisible()
  await expect(page.getByText('Date taken',{exact:true}).last()).toBeVisible()
  await expect(page.getByText('Reading current metadata locally…')).toHaveCount(0)
  await page.screenshot({path:'test-results/02-preview.png',timeout:5000})
  await page.getByRole('button',{name:'Close details'}).click()
  await page.getByRole('button',{name:'Dry run',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Dry run complete.'})).toBeVisible()
  await expect(page.getByText('Metadata write validated in memory; no files changed.')).toHaveCount(4)
  await expect(page.getByRole('button',{name:'Download ZIP'})).toHaveCount(0)
  await page.getByRole('button',{name:'Back to review'}).click()
  await page.getByRole('button',{name:'Restore 4 photos'}).click()
  await expect(page.getByRole('heading',{name:'Restoration complete.'})).toBeVisible()
  const downloadPromise=page.waitForEvent('download')
  await page.getByRole('button',{name:'Download ZIP'}).click()
  const download=await downloadPromise
  const saved=await download.path()
  expect(saved).toBeTruthy()
  const output=new ZipReader(new BlobReader(new Blob([await readFile(saved!)])),{useWebWorkers:false})
  try {
    const entries=await output.getEntries()
    expect(entries).toHaveLength(4)
    for(const entry of entries){
      if(entry.directory)throw new Error('Unexpected ZIP directory')
      const tags=await readMetadata(await entry.getData(new Uint8ArrayWriter()),entry.filename)
      const item=expected.entries.find(e=>e.path===entry.filename)
      expect(item?.status).toBe('ready')
      expect(tags.DateTimeOriginal).toBe(item?.tags.DateTimeOriginal)
      if(item?.tags.ISO)expect(Number(tags.ISO)).toBe(Number(item.tags.ISO))
    }
  } finally {await output.close()}
  expect(leaked).toEqual([])
  expect(errors).toEqual([])
  await page.screenshot({path:'test-results/04-results.png',timeout:5000})
})
test('HTML export gets a useful diagnostic without offering to restore',async({page})=>{
  const buffer=await makeZip([{path:'posts/album/0.html',bytes:new TextEncoder().encode('<html>Album</html>')}])
  await page.goto('http://127.0.0.1:4173/')
  await page.getByTestId('zip-input').setInputFiles({name:'html-export.zip',mimeType:'application/zip',buffer})
  await expect(page.getByRole('heading',{name:'Review your export.'})).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('JSON format')
  await expect(page.getByRole('button',{name:'Restore 0 photos'})).toBeDisabled()
})
test('extracted folder works with read-only browser fallback',async({page})=>{
  await page.goto('http://127.0.0.1:4173/')
  await page.getByTestId('folder-input').setInputFiles(fixture)
  await expect(page.getByRole('button',{name:'Restore 4 photos'})).toBeEnabled()
  await expect(page.getByText('Overwrite originals',{exact:true})).toHaveCount(0)
})
