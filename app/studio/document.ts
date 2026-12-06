import type { Production } from '../production/types';
import { validateProduction, type ValidationIssue } from '../production/validation';

import { applyAuthoring } from "./scoped-editor";

export type EditResult = { success: true } | { success: false; issues: ValidationIssue[] };
export type StudioSnapshot = {
  production: Production; draft: string; pending: boolean; dirty: boolean;
  canUndo: boolean; canRedo: boolean; revision: number; issues: ValidationIssue[];
};
const serialize = (p: Production) => JSON.stringify(p, null, 2);
const failure = (message: string): EditResult => ({success:false, issues:[{path:'',message}]});

export class StudioDocument {
  private production: Production;
  private draft: string;
  private saved: string;
  private canonical: string;
  private readonly sceneText = new WeakMap<Production["scenes"][number], string>();
  private past: Production[] = [];
  private future: Production[] = [];
  private issues: ValidationIssue[] = [];
  private revision = 0;
  private listeners = new Set<() => void>();
  constructor(input: unknown, private readonly capacity = 100) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 1000) throw new RangeError('Invalid history capacity');
    const result = validateProduction(input);
    if (!result.success) throw new Error(result.issues.map(i=>`${i.path}: ${i.message}`).join('\n'));
    this.production = structuredClone(result.production);
    this.canonical = this.draft = this.saved = serialize(this.production);
  }
  getSnapshot(): StudioSnapshot {
    const canonical = this.canonical;
    return {production:structuredClone(this.production), draft:this.draft, pending:this.draft!==canonical,
      dirty:canonical!==this.saved || this.draft!==canonical, canUndo:this.past.length>0,
      canRedo:this.future.length>0, revision:this.revision, issues:structuredClone(this.issues)};
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  private notify() { for (const listener of [...this.listeners]) { try { listener(); } catch (error) { console.error('Studio listener failed',error); } } }
  private reject(result: Extract<EditResult,{success:false}>): EditResult {
    this.issues=structuredClone(result.issues); this.notify(); return result;
  }
  setDraft(source: string) { this.draft=source; this.issues=[]; this.notify(); }
  discardDraft() { this.draft=this.canonical; this.issues=[]; this.notify(); }
  validateDraft(): EditResult {
    try {
      applyAuthoring(this.production, { kind: "production" }, this.draft);
      this.issues=[]; this.notify(); return {success:true};
    } catch (error) {
      return this.reject({success:false,issues:[{path:"",message:error instanceof Error ? error.message : String(error)}]});
    }
  }
  applyDraft(): EditResult {
    try {
      const next=applyAuthoring(this.production, { kind: "production" }, this.draft);
      return this.commit(next.production);
    } catch (error) {
      return this.reject({success:false,issues:[{path:"",message:error instanceof Error ? error.message : String(error)}]});
    }
  }
  edit(command: (draft: Production) => void): EditResult {
    if (this.draft!==this.canonical) return this.reject({success:false,issues:[{path:'',message:'Apply or discard pending JSON edits first.'}]});
    const candidate=structuredClone(this.production);
    try { command(candidate); } catch(error) { const result=failure(error instanceof Error?error.message:String(error)); if(!result.success) return this.reject(result); return result; }
    const result=validateProduction(candidate);
    if (!result.success) return this.reject(result);
    return this.commit(result.production);
  }
  private commit(next: Production): EditResult {
    if(next.id!==this.production.id) return this.reject({success:false,issues:[{path:'id',message:'Production identity cannot change within an editing session.'}]});
    const text = serialize(next);
    if(text!==this.canonical) {
      const previous = new Map(this.production.scenes.map(scene => [scene.id, scene]));
      const copy = structuredClone(next);
      copy.scenes = copy.scenes.map(scene => {
        const prior = previous.get(scene.id);
        if (!prior) return scene;
        const source = JSON.stringify(scene);
        const oldSource = this.sceneText.get(prior) ?? JSON.stringify(prior);
        this.sceneText.set(prior, oldSource);
        if (source === oldSource) return prior;
        this.sceneText.set(scene, source);
        return scene;
      });
      this.past.push(this.production); if(this.past.length>this.capacity) this.past.shift();
      this.future=[]; this.production=copy; this.canonical=text; this.revision++;
    }
    this.draft=this.canonical; this.issues=[]; this.notify(); return {success:true};
  }
  undo(): boolean {
    if(this.draft!==this.canonical||!this.past.length) return false;
    this.future.push(this.production); this.production=this.past.pop()!; this.changed(); return true;
  }
  redo(): boolean {
    if(this.draft!==this.canonical||!this.future.length) return false;
    this.past.push(this.production); this.production=this.future.pop()!; this.changed(); return true;
  }
  private changed() { this.revision++; this.canonical=this.draft=serialize(this.production); this.issues=[]; this.notify(); }
  markSaved(revision: number): boolean {
    if(revision!==this.revision || this.draft!==this.canonical) return false;
    this.saved=this.canonical; this.notify(); return true;
  }
}
