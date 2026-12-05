/* SND-02: original procedural effects, no external files or server. */
window.HeroSound = (() => {
    const api = window.GameAudio;
    const sin = (t,f) => Math.sin(2*Math.PI*f*t);
    const decay = (t,k) => Math.exp(-t*k);
    const thud = (t,w,n) => (0.65*sin(t,85)+0.65*n+0.12*w)*decay(t,22);
    const rustle = (t,w,n) => (w-n)*0.25*Math.sin(Math.PI*Math.min(1,t/.24))**2;
    const effects = {
        step:[.23,(t,w,n)=>thud(t,w,n)*.55+(t>.045?.16*w*decay(t-.045,28):0)],
        jump:[.32,(t,w,n)=>thud(t,w,n)*.32+rustle(t,w,n)],
        land:[.38,(t,w,n)=>thud(t,w,n)*.8],
        cloth:[.28,rustle],
        shot:[.62,(t,w,n)=>(.85*w+.55*n+.35*sin(t,65))*decay(t,15)],
        punch:[.23,(t,w,n)=>(w-n)*.35*decay(t,16)],
        kick:[.28,(t,w,n)=>(w-n)*.5*decay(t,12)],
        whip:[.34,(t,w,n)=>(w-n)*(.22*decay(t,9)+.85*decay(Math.abs(t-.065),130))],
        hit:[.25,thud],
        heavyHit:[.38,(t,w,n)=>thud(t,w,n)*1.2],
        fall:[.8,(t,w,n)=>.22*(n+.25*sin(t,160-70*t))*decay(t,3)],
        death:[.55,(t,w,n)=>.3*n*decay(t,5)+(t>.22?thud(t-.22,w,n)*.8:0)],
        ignite:[.24,(t,w,n)=>(w-n)*.5*decay(t,13)],
        flame:[.73,(t,w,n)=>.16*n+.045*w*(Math.sin(t*92)**8)],
        extinguish:[.25,(t,w,n)=>(w-n)*.24*decay(t,10)],
        click:[.15,(t,w,n)=>(.4*w+.25*sin(t,1450))*decay(t,65)],
        drink:[.65,(t,w,n)=>.20*(n+.3*sin(t,130+25*Math.sin(t*23)))*Math.sin(t*13)**4],
        sigh:[.37,(t,w,n)=>.24*n*Math.sin(Math.PI*t/.37)]
    };
    function cue(name,options={}) {
        const e=effects[name];
        return e&&api?.synth('hero:'+name,e[0],e[1],options);
    }
    let previous=null, pose='', lastTime=0, lastX=0, lastY=0, stepDistance=0, loop=null, idleSources=[];
    const idle=new Set(['torch','idleCompass','idleDrink','idleHat']);
    function stopIdle(){
        api?.stop(loop); loop=null;
        for(const source of idleSources)api?.stop(source);
        idleSources=[];
    }
    function idleCue(name){const source=cue(name);if(source)idleSources.push(source);}
    function reset(){stopIdle();previous=null;pose='';stepDistance=0;}
    function update(hero,enabled,floor){
        if(!hero||!enabled){reset();return;}
        if(previous!==hero){reset();previous=hero;lastX=hero.x;lastY=hero.y;}
        const next=hero.pose, changed=next!==pose;
        if(changed){
            stopIdle();
            stepDistance=0;
            if(next==='jump')cue('jump');
            if(next==='fall')cue('fall');
            if(next==='crouch'||next==='standUp')cue('cloth');
            if(next==='contactDeath'||next==='bulletDeath'||next==='arrowDeath')cue('death');
            pose=next;lastTime=-1;
        }
        if(!hero.dead&&next==='walk'&&hero.y===floor){
            stepDistance+=Math.abs(hero.x-lastX);
            if(stepDistance>=30){cue('step');stepDistance%=30;}
        }
        if(!hero.dead&&!hero.inPit&&lastY<floor&&hero.y===floor)cue('land');
        const cross=t=>lastTime<t&&hero.t>=t;
        if(!hero.dead&&idle.has(next)){
            if(next==='torch'){
                if(cross(.5))idleCue('ignite');
                if(hero.t>=.65&&hero.t<2.3&&!loop)loop=cue('flame',{loop:true});
                if(cross(2.3)){api?.stop(loop);loop=null;idleCue('extinguish');}
            }
            if(next==='idleCompass'&&(cross(.5)||cross(1.65)))idleCue('click');
            if(next==='idleDrink'){
                if(cross(.4))idleCue('click');
                if(cross(.625))idleCue('drink');
                if(cross(1.65))idleCue('cloth');
            }
            if(next==='idleHat'){
                if(cross(.15)||cross(1.5))idleCue('cloth');
                if(cross(.85))idleCue('sigh');
            }
        }else if(hero.dead)stopIdle();
        lastTime=hero.t;lastX=hero.x;lastY=hero.y;
    }
    return Object.freeze({cue,update,reset,stopIdle});
})();
