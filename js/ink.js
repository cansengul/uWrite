// Shared ink geometry: the canvas preview, the PDF export, and the Goodnotes
// export all draw the same smoothed Bézier curves.
//
// A stroke is either {dot:{x,y,d}} or {start:[x,y],segments:[[c1x,c1y,c2x,c2y,x,y,width]]}.

// All lengths below are in glyph units (a capital letter is about 86 units high).
const SAMPLE_STEP=2;
const MAX_SMOOTH_SIGMA=9;
const SIMPLIFY_TOLERANCE=0.45;
const MAX_KNOT_GAP=12;
const CORNER_SPAN=3;
const CORNER_ANGLE=100*Math.PI/180;
const VARIABLE_PIECE_LENGTH=4;
const DOT_SIZE=3;

const clamp01=value=>Math.max(0,Math.min(1,value));
const distance=(a,b)=>Math.hypot(b.x-a.x,b.y-a.y);

function pressureFactor(pen,pressure){
  if(pen.type==='fountain')return 1+pen.pressure*1.4*(pressure-0.5);
  if(pen.type==='brush')return 1+pen.pressure*2.4*(pressure-0.5);
  return 1;
}

function cleanPoints(points){
  const result=[];
  for(const point of points){
    if(!Number.isFinite(point?.x)||!Number.isFinite(point?.y))continue;
    const next={x:point.x,y:point.y,p:clamp01(point.p??0.5)};
    const previous=result[result.length-1];
    if(!previous||distance(previous,next)>0.4)result.push(next);
  }
  return result;
}

function resample(points){
  const lengths=[0];
  for(let i=1;i<points.length;i++)lengths.push(lengths[i-1]+distance(points[i-1],points[i]));
  const total=lengths[lengths.length-1];
  const count=Math.max(1,Math.ceil(total/SAMPLE_STEP));
  const samples=[];
  for(let i=0,segment=1;i<=count;i++){
    const at=total*i/count;
    while(segment<points.length-1&&lengths[segment]<at)segment++;
    const a=points[segment-1],b=points[segment];
    const t=clamp01((at-lengths[segment-1])/((lengths[segment]-lengths[segment-1])||1));
    samples.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,p:a.p+(b.p-a.p)*t});
  }
  return samples;
}

// Intentional sharp turns (v, z, k …) must survive the smoothing.
function findCorners(samples){
  const angles=samples.map((point,i)=>{
    if(i<CORNER_SPAN||i>=samples.length-CORNER_SPAN)return 0;
    const before=samples[i-CORNER_SPAN],after=samples[i+CORNER_SPAN];
    const ax=point.x-before.x,ay=point.y-before.y,bx=after.x-point.x,by=after.y-point.y;
    return Math.abs(Math.atan2(ax*by-ay*bx,ax*bx+ay*by));
  });
  const corners=[];
  for(let i=CORNER_SPAN;i<samples.length-CORNER_SPAN;i++){
    if(angles[i]<CORNER_ANGLE)continue;
    const around=angles.slice(i-CORNER_SPAN,i+CORNER_SPAN+1);
    if(angles[i]>=Math.max(...around)&&!(corners.length&&i-corners[corners.length-1]<=CORNER_SPAN))corners.push(i);
  }
  return corners;
}

// Gaussian filter over values[from..to]; point reflection keeps both ends fixed.
function gaussian(values,from,to,sigma){
  const result=values.slice(from,to+1);
  const radius=Math.min(Math.ceil(sigma*2.5),to-from);
  if(sigma<=0||radius<1)return result;
  const weights=[];
  for(let k=-radius;k<=radius;k++)weights.push(Math.exp(-(k*k)/(2*sigma*sigma)));
  const total=weights.reduce((sum,weight)=>sum+weight,0);
  for(let i=from+1;i<to;i++){
    let value=0;
    for(let k=-radius;k<=radius;k++){
      let j=i+k,sample;
      if(j<from)sample=2*values[from]-values[Math.min(to,2*from-j)];
      else if(j>to)sample=2*values[to]-values[Math.max(from,2*to-j)];
      else sample=values[j];
      value+=sample*weights[k+radius];
    }
    result[i-from]=value/total;
  }
  return result;
}

function simplify(samples,from,to){
  const keep=new Set([from,to]);
  const stack=[[from,to]];
  while(stack.length){
    const [a,b]=stack.pop();
    if(b-a<2)continue;
    const start=samples[a],end=samples[b];
    const dx=end.x-start.x,dy=end.y-start.y,length=dx*dx+dy*dy;
    let farthest=0,index=-1;
    for(let i=a+1;i<b;i++){
      const t=length?clamp01(((samples[i].x-start.x)*dx+(samples[i].y-start.y)*dy)/length):0;
      const offset=Math.hypot(samples[i].x-start.x-dx*t,samples[i].y-start.y-dy*t);
      if(offset>farthest){farthest=offset;index=i;}
    }
    if(farthest<=SIMPLIFY_TOLERANCE){
      if(b-a<=MAX_KNOT_GAP)continue;
      index=(a+b)>>1;
    }
    keep.add(index);
    stack.push([a,index],[index,b]);
  }
  return [...keep].sort((a,b)=>a-b);
}

// Centripetal Catmull-Rom: no loops or overshoot between unevenly spaced points.
function toBezier(p0,p1,p2,p3){
  const d2=Math.sqrt(distance(p1,p2))||1e-6;
  const d1=Math.sqrt(distance(p0,p1))||d2;
  const d3=Math.sqrt(distance(p2,p3))||d2;
  const control=(far,near,other,da)=>({
    x:(da*da*other.x-d2*d2*far.x+(2*da*da+3*da*d2+d2*d2)*near.x)/(3*da*(da+d2)),
    y:(da*da*other.y-d2*d2*far.y+(2*da*da+3*da*d2+d2*d2)*near.y)/(3*da*(da+d2))
  });
  return [p1,control(p0,p1,p2,d1),control(p3,p2,p1,d3),p2];
}

function cubicAt([a,b,c,d],t){
  const u=1-t;
  return{
    x:u*u*u*a.x+3*u*u*t*b.x+3*u*t*t*c.x+t*t*t*d.x,
    y:u*u*u*a.y+3*u*u*t*b.y+3*u*t*t*c.y+t*t*t*d.y
  };
}

function cubicPiece(curve,t0,t1){
  const [a,b,c,d]=curve;
  const derivative=t=>{
    const u=1-t;
    return{
      x:3*u*u*(b.x-a.x)+6*u*t*(c.x-b.x)+3*t*t*(d.x-c.x),
      y:3*u*u*(b.y-a.y)+6*u*t*(c.y-b.y)+3*t*t*(d.y-c.y)
    };
  };
  const start=cubicAt(curve,t0),end=cubicAt(curve,t1),d0=derivative(t0),d1=derivative(t1),third=(t1-t0)/3;
  return [start,{x:start.x+d0.x*third,y:start.y+d0.y*third},{x:end.x-d1.x*third,y:end.y-d1.y*third},end];
}

function widthProfile(samples,lengths,width,pen){
  const last=samples.length-1;
  const total=lengths[last];
  const contrast=pen.type==='brush'?0.3+0.3*pen.pressure:0.22+0.18*pen.pressure;
  const raw=samples.map((point,i)=>{
    const before=samples[Math.max(0,i-1)],after=samples[Math.min(last,i+1)];
    const downward=(after.y-before.y)/(distance(before,after)||1);
    return Math.max(0.2,Math.min(2.2,pressureFactor(pen,point.p)*(1+contrast*downward)));
  });
  const smooth=gaussian(raw,0,last,2);
  const taper=pen.type==='brush'?0.55:pen.sharpness;
  const taperLength=Math.min(total*0.4,width*(pen.type==='brush'?4:2+4*pen.sharpness));
  return smooth.map((factor,i)=>{
    const t=taperLength>0?clamp01(Math.min(lengths[i],total-lengths[i])/taperLength):1;
    const thinning=1-taper*0.8*(1-t*t*(3-2*t));
    return Math.max(width*0.15,width*factor*thinning);
  });
}

function buildInkStroke(points,{width,pen={type:'ballpoint'}}){
  const clean=cleanPoints(points);
  if(!clean.length)return null;
  const xs=clean.map(point=>point.x),ys=clean.map(point=>point.y);
  if(Math.hypot(Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys))<DOT_SIZE){
    const average=key=>clean.reduce((sum,point)=>sum+point[key],0)/clean.length;
    const size=pen.type==='brush'?1.3:1.15;
    return{dot:{x:average('x'),y:average('y'),d:width*size*Math.max(0.35,Math.min(1.6,pressureFactor(pen,average('p'))))}};
  }

  const samples=resample(clean);
  const corners=findCorners(samples);
  const sections=[0,...corners,samples.length-1];
  const sigma=0.35+clamp01(pen.stabilization??0)*MAX_SMOOTH_SIGMA/SAMPLE_STEP;
  const x=samples.map(point=>point.x),y=samples.map(point=>point.y);
  const pressures=gaussian(samples.map(point=>point.p),0,samples.length-1,3);
  const smoothed=samples.map((point,i)=>({x:point.x,y:point.y,p:pressures[i]}));
  for(let section=1;section<sections.length;section++){
    const from=sections[section-1],to=sections[section];
    const nx=gaussian(x,from,to,sigma),ny=gaussian(y,from,to,sigma);
    for(let i=from;i<=to;i++){smoothed[i].x=nx[i-from];smoothed[i].y=ny[i-from];}
  }

  const lengths=[0];
  for(let i=1;i<smoothed.length;i++)lengths.push(lengths[i-1]+distance(smoothed[i-1],smoothed[i]));
  const variable=pen.type==='fountain'||pen.type==='brush';
  const widths=variable?widthProfile(smoothed,lengths,width,pen):null;
  const widthAt=at=>{
    let low=0,high=lengths.length-1;
    while(high-low>1){
      const middle=(low+high)>>1;
      if(lengths[middle]<at)low=middle;else high=middle;
    }
    const t=clamp01((at-lengths[low])/((lengths[high]-lengths[low])||1));
    return widths[low]+(widths[high]-widths[low])*t;
  };

  const segments=[];
  const push=(curve,w)=>segments.push([curve[1].x,curve[1].y,curve[2].x,curve[2].y,curve[3].x,curve[3].y,w]);
  for(let section=1;section<sections.length;section++){
    const knots=simplify(smoothed,sections[section-1],sections[section]);
    for(let k=1;k<knots.length;k++){
      const p1=smoothed[knots[k-1]],p2=smoothed[knots[k]];
      const p0=k>1?smoothed[knots[k-2]]:{x:2*p1.x-p2.x,y:2*p1.y-p2.y};
      const p3=k<knots.length-1?smoothed[knots[k+1]]:{x:2*p2.x-p1.x,y:2*p2.y-p1.y};
      const curve=toBezier(p0,p1,p2,p3);
      if(!variable){push(curve,width);continue;}
      const from=lengths[knots[k-1]],span=lengths[knots[k]]-from;
      const pieces=Math.max(1,Math.ceil(span/VARIABLE_PIECE_LENGTH));
      for(let piece=0;piece<pieces;piece++){
        push(cubicPiece(curve,piece/pieces,(piece+1)/pieces),widthAt(from+span*(piece+0.5)/pieces));
      }
    }
  }
  return{start:[smoothed[0].x,smoothed[0].y],segments};
}

function straightInkStroke(from,to,width){
  return{start:[from.x,from.y],segments:[[
    from.x+(to.x-from.x)/3,from.y+(to.y-from.y)/3,
    from.x+(to.x-from.x)*2/3,from.y+(to.y-from.y)*2/3,
    to.x,to.y,width
  ]]};
}

function transformInkStroke(ink,mapPoint,widthScale){
  if(ink.dot){
    const [x,y]=mapPoint(ink.dot.x,ink.dot.y);
    return{dot:{x,y,d:ink.dot.d*widthScale}};
  }
  return{
    start:mapPoint(...ink.start),
    segments:ink.segments.map(([a,b,c,d,x,y,w])=>[...mapPoint(a,b),...mapPoint(c,d),...mapPoint(x,y),w*widthScale])
  };
}

function inkStrokeWidth(ink){
  if(ink.dot)return ink.dot.d;
  return ink.segments.reduce((sum,segment)=>sum+segment[6],0)/ink.segments.length;
}

// Joins neighbouring curves of (nearly) equal width into one continuous path.
function groupInkRuns(ink,tolerance){
  const runs=[];
  let run=null,reference=0,[x,y]=ink.start;
  for(const segment of ink.segments){
    if(!run||Math.abs(segment[6]-reference)>reference*tolerance){
      run={start:[x,y],curves:[],width:0};
      reference=segment[6];
      runs.push(run);
    }
    run.curves.push(segment);
    run.width+=segment[6];
    x=segment[4];y=segment[5];
  }
  for(const item of runs)item.width/=item.curves.length;
  return runs;
}

function traceInkRun(path,run){
  path.moveTo(...run.start);
  for(const [a,b,c,d,x,y] of run.curves)path.bezierCurveTo(a,b,c,d,x,y);
}

// Goodnotes stores quadratic curves, so every cubic is split until the error is below tolerance.
function inkRunToQuadratics(run,tolerance){
  const points=[{x:run.start[0],y:run.start[1]}],controls=[];
  for(const [a,b,c,d,x,y] of run.curves){
    const start=points[points.length-1];
    const curve=[start,{x:a,y:b},{x:c,y:d},{x,y}];
    const error=Math.sqrt(3)/36*Math.hypot(x-3*c+3*a-start.x,y-3*d+3*b-start.y);
    const pieces=Math.max(1,Math.ceil(Math.cbrt(error/tolerance)));
    for(let piece=0;piece<pieces;piece++){
      const [p0,c1,c2,p3]=pieces===1?curve:cubicPiece(curve,piece/pieces,(piece+1)/pieces);
      controls.push({x:(3*(c1.x+c2.x)-p0.x-p3.x)/4,y:(3*(c1.y+c2.y)-p0.y-p3.y)/4});
      points.push(p3);
    }
  }
  return{points,controls};
}

// PDF page content: real vector paths, identical in every viewer.
function inkToPdfContent(strokes,color){
  const f=value=>Number(value.toFixed(3));
  const rgb=color.map(f).join(' ');
  const out=['q',`${rgb} RG`,`${rgb} rg`,'1 J','1 j'];
  for(const ink of strokes){
    if(ink.dot){
      const {x,y,d}=ink.dot,r=d/2,k=r*0.5523;
      out.push(
        `${f(x+r)} ${f(y)} m`,
        `${f(x+r)} ${f(y+k)} ${f(x+k)} ${f(y+r)} ${f(x)} ${f(y+r)} c`,
        `${f(x-k)} ${f(y+r)} ${f(x-r)} ${f(y+k)} ${f(x-r)} ${f(y)} c`,
        `${f(x-r)} ${f(y-k)} ${f(x-k)} ${f(y-r)} ${f(x)} ${f(y-r)} c`,
        `${f(x+k)} ${f(y-r)} ${f(x+r)} ${f(y-k)} ${f(x+r)} ${f(y)} c`,
        'f'
      );
      continue;
    }
    for(const run of groupInkRuns(ink,0.05)){
      out.push(`${f(run.width)} w`,`${run.start.map(f).join(' ')} m`);
      for(const curve of run.curves)out.push(`${curve.slice(0,6).map(f).join(' ')} c`);
      out.push('S');
    }
  }
  out.push('Q');
  return out.join('\n');
}

export {
  buildInkStroke,
  groupInkRuns,
  inkRunToQuadratics,
  inkStrokeWidth,
  inkToPdfContent,
  straightInkStroke,
  traceInkRun,
  transformInkStroke
};
