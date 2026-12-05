/* SND-03: positional enemy sound cues, independent of hero audio. */
window.EnemySound=(()=>{
    const api=window.GameAudio;
    const profiles={
        'Мумия':{step:'stepAlt',pace:36,rate:.7,attack:'hiss',death:'impact'},
        'Скелет':{step:'bones',pace:32,rate:1.55,attack:'bones',death:'bones'},
        'Страж':{step:'armor',pace:38,rate:.85,attack:'grunt',death:'armor'},
        'Культист':{step:'stepAlt',pace:30,rate:1.12,attack:'grunt',death:'death'},
        'Наёмник':{step:'step',pace:33,rate:.96,attack:'shot',death:'death'},
        'Крокодил':{step:'stepAlt',pace:42,rate:.58,attack:'growl',death:'beastDeath'},
        'Лучник':{step:'stepAlt',pace:31,rate:1.3,attack:'swish',death:'death'},
        'Охранник':{step:'step',pace:35,rate:.83,attack:'shot',death:'death'}
    };
    const states=new Map();
    function cue(e,hero,name,gain,rate=1,duration){
        if(!hero||!e||!name)return null;
        const distance=Math.hypot(e.x-hero.x,e.y-hero.y);
        const attenuation=1/(1+(distance/240)**2);
        const options={gain:gain*attenuation,rate,duration};
        const source=['shot','death'].includes(name)?api?.playRecorded(name,options):api?.play('enemy:'+name,options);
        if(source){
            let state=states.get(e);
            if(!state){state={x:e.x,distance:0,sources:new Set()};states.set(e,state);}
            state.sources.add(source);
            source.addEventListener('ended',()=>state.sources.delete(source),{once:true});
        }
        return source;
    }
    function stop(e){
        const state=states.get(e);
        if(!state)return;
        for(const source of state.sources)api?.stop(source);
        states.delete(e);
    }
    function reset(){for(const e of states.keys())stop(e);}
    // Guarantee audible attacks even if recorded enemy buffers have not decoded yet.
    // Procedural attack sounds are used specifically for mummy and skeleton.
    function attack(e,hero){
        const p=profiles[e.kind];
        if(!p||e.dead)return;
        if(e.kind==='Мумия'||e.kind==='Скелет'){
            if(!hero||!api?.synth)return;
            const distance=Math.hypot(e.x-hero.x,e.y-hero.y);
            const attenuation=1/(1+(distance/240)**2);
            const mummy=e.kind==='Мумия';
            const name=mummy?'enemy:attack:mummy-hiss-v2':'enemy:attack:skeleton-bones-v2';
            const options={gain:(mummy?.884:.78)*attenuation,rate:1};
            const source=api.synth(name,mummy?.75:.44,(t,white,noise)=>{
                if(mummy){
                    const swell=Math.min(1,t/.07)*Math.pow(Math.max(0,1-t/.75),.65);
                    const raspy=Math.sin(2*Math.PI*(82*t+15*t*t));
                    return swell*(.8*(white-noise)+.23*noise+.08*raspy);
                }
                let crack=0;
                for(const onset of [0,.075,.18,.275]){
                    const dt=t-onset;
                    if(dt>=0)crack+=Math.exp(-48*dt)*
                        (.65*white+.22*Math.sin(2*Math.PI*1100*dt));
                }
                return crack;
            },options);
            if(source){
                let state=states.get(e);
                if(!state){state={x:e.x,distance:0,sources:new Set()};states.set(e,state);}
                state.sources.add(source);
                source.addEventListener('ended',()=>state.sources.delete(source),{once:true});
            }
            return;
        }
        const intimidating=['growl','grunt'].includes(p.attack);
        const gain=p.attack==='shot'?.975:intimidating?.884:.780;
        cue(e,hero,p.attack,gain,e.kind==='Охранник'?.9:1,.8);
    }
    function death(e,hero){
        stop(e);
        const p=profiles[e.kind];
        if(p)cue(e,hero,p.death,.7,e.kind==='Скелет'?1.2:1,1.15);
    }
    function update(enemies,hero){
        const present=new Set(enemies);
        for(const e of states.keys())if(!present.has(e))stop(e);
        for(const e of enemies){
            const p=profiles[e.kind];if(!p||e.dead)continue;
            let state=states.get(e);
            if(!state){state={x:e.x,distance:0,sources:new Set()};states.set(e,state);}
            if(e.pose==='walk'){
                state.distance+=Math.abs(e.x-state.x);
                if(state.distance>=p.pace){
                    state.distance%=p.pace;
                    cue(e,hero,p.step,e.kind==='Культист'?.18:.30,p.rate*(.94+Math.random()*.12),.19);
                }
            }else state.distance=0;
            state.x=e.x;
        }
    }
    return Object.freeze({update,attack,death,reset,stop});
})();
