const tabBars=new WeakSet();
const activeAnimations=new WeakMap();

export function getWorkspaceTabIndicatorGeometry(tabList,tab){
  if(!tabList||!tab)return null;
  const listRect=tabList.getBoundingClientRect();
  const tabRect=tab.getBoundingClientRect();
  const icon=tab.querySelector('svg');
  const label=tab.querySelector('.htab-label');
  const iconRect=icon?.getBoundingClientRect();
  const labelRect=label&&getComputedStyle(label).display!=='none'
    ?label.getBoundingClientRect()
    :null;
  const visibleRects=[iconRect,labelRect].filter(rect=>rect&&rect.width>0&&rect.height>0);
  if(!visibleRects.length)return{left:tabRect.left-listRect.left,width:tabRect.width};
  const left=Math.min(...visibleRects.map(rect=>rect.left));
  const right=Math.max(...visibleRects.map(rect=>rect.right));
  const center=(left+right)/2;
  const stableWidth=Math.min(94,tabRect.width-4);
  return{
    left:center-listRect.left-stableWidth/2,
    width:stableWidth
  };
}

export function animateWorkspaceTabIndicator(tabList,tab,animate=true){
  if(!tabList||!tab)return;
  const indicator=tabList.querySelector('.htab-indicator');
  const geometry=getWorkspaceTabIndicatorGeometry(tabList,tab);
  if(!indicator||!geometry)return;
  if(!animate||window.matchMedia('(prefers-reduced-motion: reduce)').matches){
    if(indicator.__uwriteIndicatorFrame)cancelAnimationFrame(indicator.__uwriteIndicatorFrame);
    indicator.style.left='0px';
    indicator.style.transform=`translateX(${geometry.left}px)`;
    indicator.style.width=`${geometry.width}px`;
    indicator.style.opacity='1';
    indicator.style.transition='none';
    return;
  }
  const listRect=tabList.getBoundingClientRect();
  const indicatorRect=indicator.getBoundingClientRect();
  const startLeft=indicatorRect.left-listRect.left;
  const startWidth=indicatorRect.width;
  const endLeft=geometry.left;
  const endWidth=geometry.width;
  if(indicator.__uwriteIndicatorFrame)cancelAnimationFrame(indicator.__uwriteIndicatorFrame);
  indicator.style.transition='none';
  indicator.style.opacity='.35';
  indicator.style.backgroundPosition=endLeft>startLeft?'0% 50%':'100% 50%';
  let startTime;
  const tick=(time)=>{
    if(startTime===undefined)startTime=time;
    const elapsed=Math.min((time-startTime)/340,1);
    const eased=1-Math.pow(1-elapsed,3);
    const left=startLeft+(endLeft-startLeft)*eased;
    const width=startWidth+(endWidth-startWidth)*eased;
    indicator.style.left='0px';
    indicator.style.transform=`translateX(${left}px)`;
    indicator.style.width=`${width}px`;
    indicator.style.opacity=String(.35+.65*eased);
    const gradientPosition=endLeft>startLeft
      ?(1-eased)*100
      :eased*100;
    indicator.style.backgroundPosition=`${gradientPosition}% 50%`;
    if(elapsed<1){
      indicator.__uwriteIndicatorFrame=requestAnimationFrame(tick);
    }else{
      indicator.style.transform=`translateX(${endLeft}px)`;
      indicator.style.width=`${endWidth}px`;
      indicator.style.opacity='1';
      delete indicator.__uwriteIndicatorFrame;
    }
  };
  indicator.__uwriteIndicatorFrame=requestAnimationFrame(tick);
}

export function initializeLiquidTabBar(tabList,{tabSelector,onSelect}){
  if(!tabList||tabBars.has(tabList))return;
  tabBars.add(tabList);
  let pointer=null;
  let suppressClick=false;
  const tabs=()=>Array.from(tabList.querySelectorAll(tabSelector)).filter(tab=>!tab.hidden);
  const nearest=(clientX)=>{
    let closest=null;
    tabs().forEach(tab=>{
      const rect=tab.getBoundingClientRect();
      const distance=Math.abs(clientX-(rect.left+rect.width/2));
      if(!closest||distance<closest.distance)closest={tab,distance};
    });
    return closest?.tab||null;
  };
  const updateIndicator=(tab,animate=true)=>{
    if(!tab)return;
    if(tabList.classList.contains('htabs')){
      const geometry=getWorkspaceTabIndicatorGeometry(tabList,tab);
      if(!geometry)return;
      const indicator=tabList.querySelector('.htab-indicator');
      if(indicator){
        animateWorkspaceTabIndicator(tabList,tab,animate);
      }
    }else{
      const tabRect=tab.getBoundingClientRect();
      const listRect=tabList.getBoundingClientRect();
      const x=tabRect.left-listRect.left;
      tabList.style.setProperty('--color-tab-indicator-x',`${x}px`);
      tabList.style.setProperty('--color-tab-indicator-width',`${tabRect.width}px`);
    }
  };
  const finish=(event,cancelled=false)=>{
    if(!pointer||pointer.id!==event.pointerId)return;
    const drag=pointer;
    pointer=null;
    tabList.classList.remove('is-dragging');
    if(cancelled){
      const active=tabs().find(tab=>tab.getAttribute('aria-selected')==='true'||tab.classList.contains('on'));
      updateIndicator(active,true);
      return;
    }
    if(!drag.moved)return;
    const selected=nearest(event.clientX);
    if(!selected)return;
    suppressClick=true;
    window.setTimeout(()=>{suppressClick=false;},0);
    if(tabList.classList.contains('htabs')&&selected.classList.contains('on')){
      updateIndicator(selected,true);
    }else{
      if(!tabList.classList.contains('htabs'))updateIndicator(selected,true);
      onSelect(selected);
    }
    selected.focus({preventScroll:true});
    event.preventDefault();
  };

  tabList.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.isPrimary===false||pointer)return;
    const target=event.target instanceof Element?event.target.closest(tabSelector):null;
    if(target?.disabled)return;
    const rect=tabList.getBoundingClientRect();
    if(event.clientY<rect.top||event.clientY>rect.bottom)return;
    pointer={id:event.pointerId,startX:event.clientX,moved:false};
  });
  tabList.addEventListener('pointermove',event=>{
    if(!pointer||pointer.id!==event.pointerId)return;
    if(!pointer.moved&&Math.abs(event.clientX-pointer.startX)<=6)return;
    pointer.moved=true;
    tabList.classList.add('is-dragging');
    try{tabList.setPointerCapture(event.pointerId);}catch{}
    if(tabList.classList.contains('htabs')){
      const available=tabs().map(tab=>getWorkspaceTabIndicatorGeometry(tabList,tab)).filter(Boolean);
      const indicator=tabList.querySelector('.htab-indicator');
      if(indicator&&available.length){
        const listRect=tabList.getBoundingClientRect();
        const width=available[0].width;
        const min=Math.min(...available.map(geometry=>geometry.left));
        const max=Math.max(...available.map(geometry=>geometry.left));
        if(indicator.__uwriteIndicatorFrame)cancelAnimationFrame(indicator.__uwriteIndicatorFrame);
        indicator.style.transition='none';
        indicator.style.left='0px';
        indicator.style.width=`${width}px`;
        indicator.style.transform=`translateX(${Math.max(min,Math.min(max,event.clientX-listRect.left-width/2))}px)`;
        indicator.style.opacity='1';
      }
    }else{
      const listRect=tabList.getBoundingClientRect();
      const selected=nearest(event.clientX);
      if(selected){
        const selectedRect=selected.getBoundingClientRect();
        const desiredX=Math.max(0,Math.min(
          listRect.width-selectedRect.width,
          event.clientX-listRect.left-selectedRect.width/2
        ));
        tabList.style.setProperty('--color-tab-indicator-x',`${desiredX}px`);
        tabList.style.setProperty('--color-tab-indicator-width',`${selectedRect.width}px`);
      }
    }
    event.preventDefault();
  });
  tabList.addEventListener('pointerup',event=>finish(event));
  tabList.addEventListener('pointercancel',event=>finish(event,true));
  if(tabList.classList.contains('htabs')){
    tabList.addEventListener('click',event=>{
      if(!(event.target instanceof Element)||suppressClick)return;
      const target=event.target.closest(tabSelector);
      if(!target||target.disabled)return;
      onSelect(target);
    });
  }
  tabList.addEventListener('click',event=>{
    if(!suppressClick)return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressClick=false;
  },true);
}

export function animateTabPanel(panel,direction){
  if(!panel||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  activeAnimations.get(panel)?.cancel();
  const offset=direction==='left'?-18:18;
  const animation=panel.animate([
    {opacity:0,transform:`translateX(${offset}px)`},
    {opacity:1,transform:'translateX(0)'}
  ],{duration:260,easing:'cubic-bezier(0.2,0.75,0.25,1)'});
  activeAnimations.set(panel,animation);
  animation.addEventListener('finish',()=>{
    if(activeAnimations.get(panel)===animation)activeAnimations.delete(panel);
  });
  animation.addEventListener('cancel',()=>{
    if(activeAnimations.get(panel)===animation)activeAnimations.delete(panel);
  });
}
