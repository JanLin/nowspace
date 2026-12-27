import AVFoundation
import AppKit
// enc <dir> <out.mp4>  dir has frames.json {w,h,fps,dur,scale,dark,frames:[[t,file]],cur:[[t,x,y]],taps:[t]}
struct J:Decodable{let w:Int,h:Int,r:Double,fps:Int,dur:Double,scale:Double,dark:Bool,frames:[[Double]],cur:[[Double]],taps:[Double]}
let a=CommandLine.arguments,dir=a[1],out=URL(fileURLWithPath:a[2])
let j=try JSONDecoder().decode(J.self,from:Data(contentsOf:URL(fileURLWithPath:dir+"/frames.json")))
func load(_ i:Int)->CGImage{let s=CGImageSourceCreateWithURL(URL(fileURLWithPath:"\(dir)/\(i).jpg") as CFURL,nil)!;return CGImageSourceCreateImageAtIndex(s,0,nil)!}
try? FileManager.default.removeItem(at:out)
let wr=try AVAssetWriter(outputURL:out,fileType:.mp4);wr.shouldOptimizeForNetworkUse=true
let inp=AVAssetWriterInput(mediaType:.video,outputSettings:[AVVideoCodecKey:AVVideoCodecType.h264,AVVideoWidthKey:j.w,AVVideoHeightKey:j.h,AVVideoColorPropertiesKey:[AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,AVVideoTransferFunctionKey:AVVideoTransferFunction_ITU_R_709_2,AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2],AVVideoCompressionPropertiesKey:[AVVideoAverageBitRateKey:750_000,AVVideoMaxKeyFrameIntervalKey:150,AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel]])
let ad=AVAssetWriterInputPixelBufferAdaptor(assetWriterInput:inp,sourcePixelBufferAttributes:[kCVPixelBufferPixelFormatTypeKey as String:kCVPixelFormatType_32BGRA,kCVPixelBufferWidthKey as String:j.w,kCVPixelBufferHeightKey as String:j.h])
wr.add(inp);wr.startWriting();wr.startSession(atSourceTime:.zero)
let cs=CGColorSpace(name:CGColorSpace.sRGB)!
func ctx(_ p:UnsafeMutableRawPointer?,_ r:Int)->CGContext{CGContext(data:p,width:j.w,height:j.h,bitsPerComponent:8,bytesPerRow:r,space:cs,bitmapInfo:CGImageAlphaInfo.premultipliedFirst.rawValue|CGBitmapInfo.byteOrder32Little.rawValue)!}
func draw(_ c:CGContext,_ im:CGImage,_ t:Double){
 c.draw(im,in:CGRect(x:0,y:0,width:j.w,height:j.h))
 // piecewise linear through the timed cursor samples
 guard !j.cur.isEmpty else{return}
 var k=0;while k+1<j.cur.count&&j.cur[k+1][0]<=t{k+=1}
 var x=j.cur[k][1],y=j.cur[k][2];if k+1<j.cur.count,j.cur[k+1][0]>j.cur[k][0]{let f=max(0,min(1,(t-j.cur[k][0])/(j.cur[k+1][0]-j.cur[k][0])));x+=(j.cur[k+1][1]-x)*f;y+=(j.cur[k+1][2]-y)*f}
 var r=j.r*j.scale;for p in j.taps{let d=t-p;if d>=0&&d<0.3{r*=1-0.35*sin(d/0.3*Double.pi)}}
 let R=CGRect(x:x*j.scale-r,y:Double(j.h)-y*j.scale-r,width:2*r,height:2*r)
 c.setFillColor(CGColor(srgbRed:0.5,green:0.48,blue:0.44,alpha:0.45));c.fillEllipse(in:R)
 c.setStrokeColor(j.dark ? CGColor(srgbRed:0.937,green:0.925,blue:0.902,alpha:1):CGColor(srgbRed:0.118,green:0.11,blue:0.098,alpha:1));c.setLineWidth(1.8*j.scale);c.strokeEllipse(in:R.insetBy(dx:j.scale,dy:j.scale))
}
let n=Int(j.dur*Double(j.fps));var k=0,im=load(0)
func save(_ i:CGImage,_ p:String){let d=CGImageDestinationCreateWithURL(URL(fileURLWithPath:p) as CFURL,"public.jpeg" as CFString,1,nil)!;CGImageDestinationAddImage(d,i,[kCGImageDestinationLossyCompressionQuality:0.85] as CFDictionary);CGImageDestinationFinalize(d)}
let base=out.deletingPathExtension().path
let cols=3,sheet=CGContext(data:nil,width:j.w*3/2,height:j.h,bitsPerComponent:8,bytesPerRow:0,space:cs,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!;var cell=0
for i in 0..<n{autoreleasepool{
 let t=Double(i)/Double(j.fps);var ch=false;while k+1<j.frames.count&&j.frames[k+1][0]<=t{k+=1;ch=true};if ch{im=load(k)}
 while !inp.isReadyForMoreMediaData{usleep(1000)}
 var pb:CVPixelBuffer?;CVPixelBufferPoolCreatePixelBuffer(nil,ad.pixelBufferPool!,&pb);CVPixelBufferLockBaseAddress(pb!,[])
 let c=ctx(CVPixelBufferGetBaseAddress(pb!),CVPixelBufferGetBytesPerRow(pb!));draw(c,im,t)
 if i==0{save(c.makeImage()!,base+".jpg")}
 if cell<6&&i==(n-1)*(cell+1)/6{sheet.draw(c.makeImage()!,in:CGRect(x:cell%cols*j.w/2,y:(1-cell/cols)*j.h/2,width:j.w/2,height:j.h/2));cell+=1}
 CVPixelBufferUnlockBaseAddress(pb!,[]);ad.append(pb!,withPresentationTime:CMTime(value:CMTimeValue(i),timescale:CMTimeScale(j.fps)))}}
save(sheet.makeImage()!,base+".sheet.jpg")
inp.markAsFinished();let g=DispatchSemaphore(value:0);wr.finishWriting{g.signal()};g.wait();exit(wr.status == .completed ? 0:1)
