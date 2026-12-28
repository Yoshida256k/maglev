"""CadQuery のアセンブリを VTK の画面外描画で PNG にする（各フォルダの render_views.py で共通）"""
import vtk
from jp_font import JP_FONT


def actors(asm, tol=0.2):
    """tol を小さくすると、円がなめらかになる（0.02 くらいまで）"""
    out=[]
    for ch in asm.children:
        shp = ch.obj.val() if hasattr(ch.obj,"val") else ch.obj
        pd = shp.toVtkPolyData(tol, 0.05)
        m=vtk.vtkPolyDataMapper(); m.SetInputData(pd)
        a=vtk.vtkActor(); a.SetMapper(m)
        r,g,b,al = ch.color.toTuple() if ch.color else (0.7,0.7,0.7,1)
        p=a.GetProperty(); p.SetColor(r,g,b); p.SetInterpolationToPhong(); p.SetSpecular(0.25); p.SetSpecularPower(30)
        if al<1: p.SetOpacity(al)
        out.append(a)
    return out


def _labels(ren, labels, size):
    """3D の点から (dx, dy) ピクセルずらした所に名札を置き、点の印と引き出し線でつなぐ。線はすべての名札の下に描く"""
    def flat(src, color, width=1.0):
        m=vtk.vtkPolyDataMapper2D(); m.SetInputConnection(src.GetOutputPort())
        a=vtk.vtkActor2D(); a.SetMapper(m); a.GetProperty().SetColor(*color); a.GetProperty().SetLineWidth(width); ren.AddActor2D(a)
    texts=[]
    for text,anchor,offset in labels:
        c=vtk.vtkCoordinate(); c.SetCoordinateSystemToWorld(); c.SetValue(*anchor); ax,ay=c.GetComputedDoubleDisplayValue(ren)
        tx,ty=ax+offset[0],ay+offset[1]
        for color,width in (((1,1,1),5),((0.10,0.10,0.14),2)):        # 暗い物の上でも見えるように白く縁取る
            ln=vtk.vtkLineSource(); ln.SetPoint1(ax,ay,0); ln.SetPoint2(tx,ty,0); flat(ln,color,width)
        for color,r in (((1,1,1),7),((0.90,0.10,0.35),5)):
            dot=vtk.vtkRegularPolygonSource(); dot.SetNumberOfSides(20); dot.SetRadius(r); dot.SetCenter(ax,ay,0); flat(dot,color)
        texts.append((text,tx,ty))
    for text,tx,ty in texts:
        ta=vtk.vtkTextActor(); ta.SetInput(f" {text} "); tp=ta.GetTextProperty(); tp.SetFontSize(size); tp.SetColor(0.08,0.08,0.10)
        tp.SetFontFamily(vtk.VTK_FONT_FILE); tp.SetFontFile(JP_FONT); tp.SetJustificationToCentered(); tp.SetVerticalJustificationToCentered()
        tp.SetBackgroundColor(1,1,1); tp.SetBackgroundOpacity(1.0); tp.SetFrame(1); tp.SetFrameColor(0.35,0.35,0.40); tp.SetFrameWidth(1)
        ta.SetPosition(tx,ty); ren.AddActor2D(ta)


def render(acts, pos, foc, fname, texts=(), size=(1600,1100), bg=(1,1,1), labels=(), label_size=22):
    """labels は (文字, 3D の点, (dx, dy)) の並び。dx・dy は点から名札までのピクセル数（右・上が正）"""
    ren=vtk.vtkRenderer(); ren.SetBackground(*bg); ren.SetUseDepthPeeling(1); ren.SetMaximumNumberOfPeels(8)
    for a in acts: ren.AddActor(a)
    for (t,x,y,s) in texts:
        ta=vtk.vtkTextActor(); ta.SetInput(t); tp=ta.GetTextProperty(); tp.SetFontSize(s); tp.SetColor(0.1,0.1,0.1)
        tp.SetFontFamily(vtk.VTK_FONT_FILE); tp.SetFontFile(JP_FONT); ta.SetPosition(x,y); ren.AddActor2D(ta)
    cam=ren.GetActiveCamera(); cam.SetPosition(*pos); cam.SetFocalPoint(*foc); cam.SetViewUp(0,0,1); ren.ResetCameraClippingRange()
    kit=vtk.vtkLightKit(); kit.AddLightsToRenderer(ren)
    rw=vtk.vtkRenderWindow(); rw.SetOffScreenRendering(1); rw.SetAlphaBitPlanes(1); rw.SetMultiSamples(0); rw.SetSize(*size); rw.AddRenderer(ren)
    _labels(ren,labels,label_size)
    rw.Render()
    w=vtk.vtkWindowToImageFilter(); w.SetInput(rw); w.Update()
    pw=vtk.vtkPNGWriter(); pw.SetFileName(fname); pw.SetInputConnection(w.GetOutputPort()); pw.Write(); print("wrote",fname)
