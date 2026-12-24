"""CadQuery のアセンブリを VTK の画面外描画で PNG にする（両案の render_views.py で共通）"""
import vtk
from jp_font import JP_FONT


def actors(asm):
    out=[]
    for ch in asm.children:
        shp = ch.obj.val() if hasattr(ch.obj,"val") else ch.obj
        pd = shp.toVtkPolyData(0.2, 0.05)
        m=vtk.vtkPolyDataMapper(); m.SetInputData(pd)
        a=vtk.vtkActor(); a.SetMapper(m)
        r,g,b,al = ch.color.toTuple() if ch.color else (0.7,0.7,0.7,1)
        p=a.GetProperty(); p.SetColor(r,g,b); p.SetInterpolationToPhong(); p.SetSpecular(0.25); p.SetSpecularPower(30)
        if al<1: p.SetOpacity(al)
        out.append(a)
    return out


def render(acts, pos, foc, fname, texts=(), size=(1600,1100), bg=(1,1,1)):
    ren=vtk.vtkRenderer(); ren.SetBackground(*bg); ren.SetUseDepthPeeling(1); ren.SetMaximumNumberOfPeels(8)
    for a in acts: ren.AddActor(a)
    for (t,x,y,s) in texts:
        ta=vtk.vtkTextActor(); ta.SetInput(t); tp=ta.GetTextProperty(); tp.SetFontSize(s); tp.SetColor(0.1,0.1,0.1)
        tp.SetFontFamily(vtk.VTK_FONT_FILE); tp.SetFontFile(JP_FONT); ta.SetPosition(x,y); ren.AddActor2D(ta)
    cam=ren.GetActiveCamera(); cam.SetPosition(*pos); cam.SetFocalPoint(*foc); cam.SetViewUp(0,0,1); ren.ResetCameraClippingRange()
    kit=vtk.vtkLightKit(); kit.AddLightsToRenderer(ren)
    rw=vtk.vtkRenderWindow(); rw.SetOffScreenRendering(1); rw.SetAlphaBitPlanes(1); rw.SetMultiSamples(0); rw.SetSize(*size); rw.AddRenderer(ren); rw.Render()
    w=vtk.vtkWindowToImageFilter(); w.SetInput(rw); w.Update()
    pw=vtk.vtkPNGWriter(); pw.SetFileName(fname); pw.SetInputConnection(w.GetOutputPort()); pw.Write(); print("wrote",fname)
