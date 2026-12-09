import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {createAccountingRouter} from '../../routes/accountingDocuments';
import {verifyDraftBody, draftParserErrors} from '../financialDrafts/jsonBoundary';

import {createDocumentIntakeRouter} from '../../routes/documentIntake';
type ReturnStage = {stage:'track'|'post'|'confirm'|'reverse'|'replace', documentId:string, returnReference?:string};

export async function postInvoiceAndCreditFromForms(company:string, customer:string, actor:string, supplierMode = false, returns?:ReturnStage, prefillOriginal?:string) {
  const start = returns ? ((returns.stage === 'post' || returns.stage === 'reverse') ? '/supplier-credit-notes/' : '/bills/') + returns.documentId : supplierMode ? '/documents' : '/invoices/new';
  const root = process.cwd();
  const build = createRequire(path.join(root,'artifacts/api-server/package.json'))('esbuild');
  const dir = mkdtempSync(path.join(os.tmpdir(),'invoice-credit-form-'));
  const app = express();
  let accept!: (value:{invoice:string,credit:string}) => void;
  let fail!: (error:Error) => void;
  const result = new Promise<{invoice:string,credit:string}>((resolve,reject) => { accept = resolve; fail = reject; });
  let browser:ReturnType<typeof spawn> | undefined;
  let timer:ReturnType<typeof setTimeout> | undefined;
  const listener = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve,reject) => listener.once('listening',resolve).once('error',reject));
    app.use(express.json({verify:verifyDraftBody}), draftParserErrors);
    const auth:express.RequestHandler = (req,_res,next) => {
      (req as any).userId = actor;
      next();
    };
    app.use('/api/companies/:companyId/document-intake',createDocumentIntakeRouter(auth));
    app.use('/api/companies/:companyId',createAccountingRouter(auth));
    if (supplierMode) app.use('/fixture-files',express.static(path.join(root,'tools/accounting-flow/fixtures')));
    const bundle = path.join(dir,'bundle.js');
    build.buildSync({entryPoints:[path.join(root,'tools/accounting-flow',prefillOriginal ? 'supplier-prefill-form-entry.jsx' : returns ? 'returns-form-entry.jsx' : supplierMode ? 'supplier-form-entry.jsx' : 'form-entry.jsx')],outfile:bundle,
      bundle:true,jsx:'automatic',nodePaths:[path.join(root,'artifacts/ledgerly/node_modules')],
      alias:{'@/lib/useCompany':path.join(root,'tools/accounting-flow/browser-company.mjs'),'@':path.join(root,'artifacts/ledgerly/src')},
      define:{'import.meta.env.BASE_URL':'"/"','process.env.NODE_ENV':'"production"'}});
    app.get('/bundle.js',(_req,res) => res.sendFile(bundle));
    app.get(start,(_req,res) => res.type('html').send(
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.syntheticCompany=' +
      JSON.stringify({id:company, customer, prefillOriginal, stage:returns?.stage,returnReference:returns?.returnReference, name:'Synthetic customer journey',vat_registered:true})+
      '</script><script src="/bundle.js"></script>'));
    app.post('/result',(req,res) => {
      res.sendStatus(200);
      if (req.body.error) fail(Error(req.body.error));
      else accept(req.body);
    });
    const address = listener.address();
    assert.ok(address && typeof address !== 'string');
    browser = spawn('chromium',['--headless','--disable-gpu','--disable-background-networking',
      '--user-data-dir='+dir+'/profile','http://127.0.0.1:'+address.port+start],{stdio:'ignore'});
    browser.once('error',fail);
    browser.once('exit',code => fail(Error('Chromium exited: '+code)));
    timer = setTimeout(() => fail(Error('Invoice-entry browser timed out')),60000);
    return await result;
  } finally {
    clearTimeout(timer);
    if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
      const stopped = new Promise<void>(resolve => browser!.once('exit',()=>resolve()));
      browser.kill('SIGKILL');
      await stopped;
    }
    listener.closeAllConnections();
    await new Promise<void>(resolve => listener.close(()=>resolve()));
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}
