const routeKeys = ['origin_country','origin_postcode','destination_country','destination_postcode','vehicle_type'];
const countryEnglish = (() => {
  try { return new Intl.DisplayNames('en', {type:'region'}); } catch { return null; }
})();
function asElement(name, text, classes) {
  const node = document.createElement(name);
  if (text) node.textContent = text;
  if (classes) node.className = classes;
  return node;
}
function asButton(text) {
  const button = asElement('button', text, 'secondary-action rate-button');
  button.type = 'button';
  return button;
}
function externalLink(label, url) {
  const a = asElement('a', label);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function readRoute(getRoute) {
  const data = getRoute() || {};
  const safe = {};
  for (const key of routeKeys) {
    if (typeof data[key] === 'string') safe[key] = data[key].trim().slice(0,20);
  }
  safe.origin_country = (safe.origin_country || '').toUpperCase();
  safe.destination_country = (safe.destination_country || '').toUpperCase();
  safe.origin_postcode = (safe.origin_postcode || '').toUpperCase();
  safe.destination_postcode = (safe.destination_postcode || '').toUpperCase();
  return safe;
}
function validLite(input) {
  return ['origin','destination'].every(side =>
    /^[A-Z]{2}$/.test(input[side+'_country']) && /^[A-Z0-9][A-Z0-9 -]{1,10}$/.test(input[side+'_postcode']));
}
function signature(payload) {
  return routeKeys.map(key=>payload[key]||'').join('\t');
}
function mapsLink(payload) {
  function place(side) {
    const country = payload[side+'_country'];
    let name = country;
    try { name = countryEnglish?.of(country) || country; } catch {}
    return payload[side+'_postcode'] + ', ' + name;
  }
  const link = new URL('https://www.google.com/maps/dir/');
  link.searchParams.set('api','1');
  link.searchParams.set('origin',place('origin'));
  link.searchParams.set('destination',place('destination'));
  link.searchParams.set('travelmode','driving');
  return link.href;
}
function getModeLabel(mode) {
  return mode === 'light_truck' ? 'light truck profile'
    : mode === 'heavy_truck' ? 'heavy truck profile (40 t, 4.1 m)' : 'passenger-car route';
}
const svgNS = 'http://www.w3.org/2000/svg';
function svgNode(name, attrs) {
  const node = document.createElementNS(svgNS,name);
  for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,String(v));
  return node;
}
function collectPoints(path) {
  return (Array.isArray(path) ? path : []).slice(0,125).filter(p=>
    Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1])&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90);
}
function routeDiagram(routes, selected) {
  const containing = asElement('div',null,'rate-route-sketch');
  const paths = routes.map(route=>collectPoints(route.path));
  const all = paths.flat();
  if (all.length < 2) return containing;
  const lons = all.map(p=>p[0]);
  const lats = all.map(p=>p[1]);
  const minLon=Math.min(...lons), maxLon=Math.max(...lons);
  const minLat=Math.min(...lats), maxLat=Math.max(...lats);
  const corr=Math.max(0.25,Math.cos((minLat+maxLat)/2*Math.PI/180));
  const w=(maxLon-minLon)*corr, h=maxLat-minLat;
  const scale=Math.min(325/Math.max(w,0.001),125/Math.max(h,0.001));
  const project=([lon,lat])=>[
    Math.round(180+((lon-(minLon+maxLon)/2)*corr*scale)),
    Math.round(75-((lat-(minLat+maxLat)/2)*scale))
  ];
  const svg=svgNode('svg',{viewBox:'0 0 360 150',width:'100%',height:'120',role:'img','aria-label':'Schematic preview of available routes, no map tiles'});
  svg.append(svgNode('rect',{x:0,y:0,width:360,height:150,rx:9,fill:'#f2f6f9'}));
  const order=paths.map((_,i)=>i).sort((a,b)=>Number(a===selected)-Number(b===selected));
  for (const i of order) {
    if (paths[i].length<2) continue;
    svg.append(svgNode('polyline',{
      points:paths[i].map(p=>project(p).join(',')).join(' '),
      fill:'none',stroke:i===selected?'#2d628f':'#9ab2c6','stroke-width':i===selected?3:2,
      'stroke-linecap':'round','stroke-linejoin':'round'
    }));
  }
  const active=paths[selected] || paths.find(p=>p.length>1);
  if (active?.length>1) {
    for (const [point,color] of [[active[0],'#29836a'],[active.at(-1),'#a34f3c']]) {
      const [cx,cy]=project(point);
      svg.append(svgNode('circle',{cx,cy,r:4,fill:color,stroke:'#fff','stroke-width':1}));
    }
  }
  containing.append(svg);
  return containing;
}

export function attachRoutePicker({host,getRoute,onDistance,isCurrent=()=>true,token}) {
  if (!host) return {destroy(){}};
  const section=asElement('div',null,'rate-route-picker');
  const actions=asElement('div',null,'rate-actions');
  const fetchButton=asButton('Find road routes');
  const mapsButton=asButton('Open Google Maps (car)');
  const status=asElement('p','Use a full postcode for each endpoint, or enter kilometres manually.','rate-note');
  status.setAttribute('role','status');
  const output=asElement('div',null,'rate-route-options');
  actions.append(fetchButton,mapsButton);
  section.append(actions,status,output);
  host.append(section);

  let generation=0, controller=null;
  const alive=()=>isCurrent() && section.isConnected;
  mapsButton.onclick=()=> {
    const data=readRoute(getRoute);
    if (!validLite(data)) {
      status.textContent='Enter two-letter country codes and both postcodes before opening directions.';
      return;
    }
    const a=externalLink('Open Google Maps (car)',mapsLink(data));
    section.append(a);
    a.click();
    a.remove();
  };
  fetchButton.onclick=async()=> {
    const data=readRoute(getRoute);
    const stamp=signature(data);
    output.replaceChildren();
    if (!validLite(data)) {
      status.textContent='Enter two-letter country codes and both full postcodes.';
      return;
    }
    const ticket=++generation;
    controller?.abort();
    const currentController=new AbortController();
    controller=currentController;
    const timer=setTimeout(()=>currentController.abort(),30000);
    fetchButton.disabled=true;
    try {
      status.textContent='Looking up postcode-to-postcode road routes…';
      const bearer=typeof token === 'function' ? await token() : token;
      if (!alive() || ticket!==generation) return;
      if (!bearer) {
        status.textContent='Sign in to find road routes. You can still enter kilometres manually.';
        return;
      }
      const response=await fetch('/api/rate-route', {
        method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer '+bearer},
        body:JSON.stringify(data),signal:currentController.signal
      });
      const reply=await response.json().catch(()=>({}));
      if (!alive() || ticket!==generation) return;
      if (signature(readRoute(getRoute))!==stamp) {
        status.textContent='The route inputs changed. Find routes again for the new postcodes.';
        return;
      }
      const routes=(Array.isArray(reply.routes)?reply.routes:[]).slice(0,3).filter(route=>
        route && Number.isFinite(route.km) && route.km>0);
      if (!response.ok || !routes.length) {
        status.textContent=typeof reply.error==='string' ? reply.error
          : 'No route was returned. Use Google Maps or enter the distance manually.';
        return;
      }
      const label=getModeLabel(reply.mode);
      status.textContent='Approximate, postcode to postcode · '+label+'. Check access, truck restrictions, ferries or permits separately.';
      const buttons=asElement('div',null,'rate-actions');
      const map=asElement('div');
      const format=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
      let selected=-1;
      const render=(i)=>{
        selected=i;
        map.replaceChildren(routeDiagram(routes,Math.max(0,i)));
        for (const [index,button] of [...buttons.children].entries()) button.setAttribute('aria-pressed',String(index===selected));
      };
      for (const [i,route] of routes.entries()) {
        const name = route.kind==='short' ? 'Short' : i===0 ? 'Balanced' : 'Alternative';
        const hints = [route.toll?'tolls':'',route.ferry?'ferry':''].filter(Boolean);
        const caption = name+' · '+format.format(route.km)+' km'+(Number.isFinite(route.minutes)?' · '+route.minutes+' min':'')+(hints.length?' · '+hints.join(', '):'');
        const button=asButton(caption);
        button.title='Use this distance';
        button.onclick=()=>{
          if (!alive() || signature(readRoute(getRoute))!==stamp) {
            output.replaceChildren();
            status.textContent='The route inputs changed. Find routes again.';
            return;
          }
          onDistance(route.km,'Geoapify — '+label);
          render(i);
          status.textContent='Distance entered: '+format.format(route.km)+' km · '+label+'. Edit it if needed.';
        };
        buttons.append(button);
      }
      const attribution=asElement('p',null,'rate-note');
      attribution.append('Powered by ',externalLink('Geoapify','https://www.geoapify.com/'),' · © ',externalLink('OpenStreetMap contributors','https://www.openstreetmap.org/copyright'));
      output.append(buttons,map,attribution);
      render(-1);
    } catch (error) {
      if (!alive() || ticket!==generation) return;
      status.textContent=error?.name==='AbortError'?'Route lookup timed out. Enter the distance manually.':'Route lookup is unavailable. Use Google Maps or enter the distance manually.';
    } finally {
      clearTimeout(timer);
      if (alive() && ticket===generation) fetchButton.disabled=false;
    }
  };
  return {destroy(){ generation++; controller?.abort(); section.remove(); }};
}
