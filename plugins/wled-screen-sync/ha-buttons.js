'use strict';
// Vetro API v1 has no shard MQTT hook. Reuse the installed service modules,
// leaving Vetro's own connection, rules and client ID untouched.
function runtime(){
    var service='/opt/usr/apps/vetrotvapp/res/wgt/service/';
    var bridge=require(service+'mqtt-bridge.js');
    return {read:bridge.readConfig,Client:require(service+'mqtt.js').MqttClient};
}
module.exports=function(action,load,storage){
    var client=null,timer=null,key=null,status='Off',ready=false,busy=false,last=0;
    var command='',availability='',discovery=[];
    var actions=['start','stop','restart'];
    var enabled=false,loaded=false,owner=null,pending=Object.create(null);
    var fs=require('fs');
    function hash(value){return require('crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');}
    function restore(){
        if(loaded)return;
        loaded=true;
        if(!storage)return;
        try{
            JSON.parse(fs.readFileSync(storage,'utf8')).forEach(function(id){
                if(typeof id==='string'&&/^[a-f0-9]{64}$/.test(id))pending[id]={};
            });
        }catch(e){}
    }
    // Only fingerprints survive a restart. Never persist credentials or broker addresses.
    function persist(){
        if(!storage)return;
        var ids=Object.keys(pending);
        if(owner&&ids.indexOf(owner.id)<0)ids.push(owner.id);
        try{
            fs.writeFileSync(storage+'.tmp',JSON.stringify(ids),{mode:384});
            fs.renameSync(storage+'.tmp',storage);
        }catch(e){}
    }
    function disconnect(c){if(c)try{c.close();}catch(e){}}
    function clearRecords(c,record){
        c.publish(record.availability,'offline',{retain:true});
        record.topics.forEach(function(t){c.publish(t,'',{retain:true});});
    }
    function close(){
        var old=client,live=ready;
        client=null;ready=false;key=null;
        if(owner){
            pending[owner.id]=owner;
            if(old&&live){
                try{clearRecords(old,owner);delete pending[owner.id];}catch(e){}
            }
            owner=null;persist();
        }
        disconnect(old);
    }
    function cancel(id){
        var job=pending[id];
        if(!job)return;
        delete pending[id];disconnect(job.retry);persist();
    }
    function cleanup(){
        Object.keys(pending).forEach(function(id){
            var job=pending[id];
            if(!job.options||job.retry)return;
            try{
                var c=new job.Client(Object.assign({},job.options,{clientId:'clean-'+id.slice(0,16),will:null}));
                job.retry=c;
                function current(){return pending[id]===job&&job.retry===c;}
                function failed(){
                    if(!current())return;
                    job.retry=null;disconnect(c);
                }
                c.on('error',failed);
                c.on('close',failed);
                c.on('connect',function(){
                    if(!current())return;
                    try{
                        clearRecords(c,job);
                        // The client's publishes are QoS 0. Wait for a subsequent
                        // broker response before retiring this cleanup connection.
                        c.subscribe(job.command);
                    }catch(e){failed();}
                });
                c.on('subscribed',function(r){
                    if(!current()||r.topic!==job.command)return;
                    cancel(id);
                    if(!enabled&&!Object.keys(pending).length)idle();
                });
                c.connect();
            }catch(e){job.retry=null;}
        });
    }
    function idle(){clearInterval(timer);timer=null;status='Off';}
    function refresh(){
        sync();
        cleanup();
        if(!enabled&&!Object.keys(pending).length)idle();
    }
    function sync(){
        try {
            var api=(load||runtime)(),cfg=api.read();
            if(!cfg||cfg.enabled===false||!cfg.host){
                close();status='Waiting for Vetro MQTT';return;
            }
            if(!cfg.clientId){
                close();status='Save the MQTT connection in Vetro to create a device ID';return;
            }
            var id=encodeURIComponent(cfg.clientId).replace(/%/g,'_');
            var base=(cfg.topicPrefix||'vetro')+'/'+id+'/ambilight';
            var next=require('crypto').createHash('sha256').update(JSON.stringify(cfg)).digest('hex');
            var fingerprint=hash([cfg.host,cfg.port||(cfg.tls?8883:1883),!!cfg.tls,id]);
            var opts={
                host:cfg.host,port:cfg.port||(cfg.tls?8883:1883),tls:cfg.tls===true,ca:cfg.ca||undefined,
                username:cfg.username,password:cfg.password,clientId:'amb-'+require('crypto').createHash('sha256').update(id).digest('hex').slice(0,18),
                will:{topic:base+'/availability',payload:'offline',retain:true}
            };
            var topics=actions.map(function(a){return 'homeassistant/button/'+id+'/ambilight_'+a+'/config';});
            var record={id:fingerprint,options:opts,Client:api.Client,availability:base+'/availability',command:base+'/set',topics:topics};
            if(!enabled){
                if(pending[fingerprint]&&!pending[fingerprint].retry)pending[fingerprint]=record;
                return;
            }
            if(client && next===key)return;
            // A reconnect to the same device must retain ownership even if
            // the next connection fails before its subscription is accepted.
            if(owner&&owner.id===fingerprint&&!client)owner=record;
            else close();
            key=next;status='Connecting';
            command=base+'/set';availability=base+'/availability';
            if(pending[fingerprint]){
                owner=record;
                cancel(fingerprint);
            }
            discovery=topics;
            var c=new api.Client(opts);
            client=c;
            c.on('connect',function(){if(client===c)c.subscribe(command);});
            c.on('subscribed',function(r){
                if(client!==c||r.topic!==command)return;
                if(!r.accepted){status='Broker refused the command subscription';return;}
                owner=record;persist();
                actions.forEach(function(a,i){
                    var button={name:'Ambilight '+a.charAt(0).toUpperCase()+a.slice(1),
                        unique_id:id+'_ambilight_'+a,command_topic:command,payload_press:a,retain:false,
                        availability_topic:availability,device:{identifiers:[id],name:cfg.deviceName||'Vetro'}};
                    c.publish(discovery[i],JSON.stringify(button),{retain:true});
                });
                c.publish(availability,'online',{retain:true});
                ready=true;status='Connected';
            });
            c.on('message',function(m){
                if(c!==client||!ready||busy||m.topic!==command||m.retained||m.duplicate||m.payload.length>16)return;
                var a=m.payload.toString('utf8').trim().toLowerCase();
                if(actions.indexOf(a)<0||Date.now()-last<500)return;
                last=Date.now();busy=true;
                Promise.resolve().then(function(){
                    if(c===client && ready)return action(a);
                }).then(function(result){
                    if(c===client && result)status=result.ok?'Connected · '+a+' accepted':'Command failed: '+a;
                },function(){if(c===client)status='Command failed: '+a;}).then(function(){busy=false;});
            });
            c.on('error',function(){if(c===client)status='MQTT connection error';});
            c.on('close',function(){
                if(c===client){ready=false;client=null;status='Reconnecting';}
            });
            c.connect();
        }catch(e){close();status='Vetro MQTT service unavailable';}
    }
    function stop(){
        enabled=false;close();
        Object.keys(pending).forEach(function(id){
            var c=pending[id].retry;
            pending[id].retry=null;disconnect(c);
        });
        idle();
    }
    return {stop:stop,status:function(){
        return !enabled&&Object.keys(pending).length?'Waiting to remove MQTT buttons':status;
    },enable:function(on){
        restore();
        enabled=!!on;
        if(!enabled)close();
        if(!enabled&&!Object.keys(pending).length){idle();return;}
        if(!timer)timer=setInterval(refresh,10000);
        refresh();
    }};
};
