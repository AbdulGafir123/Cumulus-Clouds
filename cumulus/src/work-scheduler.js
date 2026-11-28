// Change the amount of WORK queued, never the quality of a finished image.
// GPU completion timings grow/shrink batches of small photographic tiles.
export class GPUWorkBudget {
  constructor() { this.batch=1;this.spare=0;this.notBefore=0;this.lastMs=0; }
  completed(ms,work) {
    if(!(ms>0)||!Number.isFinite(ms)||!work) return;
    this.lastMs=ms;
    if(!work.photo||!work.tiles) { this.notBefore=0;return; }
    const target=work.mobile?6:10,maxBatch=work.mobile?8:16;
    if(!work.cacheHeavy) {
      if(ms>target*1.25) {
        this.batch=Math.max(1,Math.min(this.batch-1,Math.floor(work.tiles*target/ms*.85)));
        this.spare=0;
      } else if(ms<target*.65 && ++this.spare>=3) {
        this.batch=Math.min(maxBatch,this.batch+1);this.spare=0;
      } else if(ms>=target*.65) this.spare=0;
    }
    // Fast first reveal; after that, leave headroom for input/compositing and
    // let the GPU cool between submissions instead of running at 100% duty.
    const duty=work.firstImage ? .65 : work.mobile ? .38 : .55;
    this.notBefore=work.started+Math.min(300,ms/duty);
  }
  delay(now) { return Math.max(0,this.notBefore-now-1.2); }
  interrupt() { this.notBefore=0; }
}
